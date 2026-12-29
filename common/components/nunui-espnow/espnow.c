#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_now.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "mbedtls/md.h"

#include "espnow_core.h"
#include "nunui_espnow.h"
#include "nunui_gateway_core.h"

static const char *TAG = "espnow";

// What the Wi-Fi task received, until the Ruby task sorts it into the inboxes.
// That only happens when it calls a method here, so as many wait as in the
// code's inbox.
#ifndef NUNUI_ESPNOW_QUEUE_LENGTH
#define NUNUI_ESPNOW_QUEUE_LENGTH 32
#endif
// Then it waits for its reader. A line of speech takes seconds to say, so a
// few are plenty for the relay board.
#ifndef NUNUI_ESPNOW_OWN_INBOX_LENGTH
#define NUNUI_ESPNOW_OWN_INBOX_LENGTH 16
#endif
#ifndef NUNUI_ESPNOW_CODE_INBOX_LENGTH
#define NUNUI_ESPNOW_CODE_INBOX_LENGTH 32
#endif
// Broadcast takes one of ESP-NOW's.
#define MAX_PEERS (ESP_NOW_MAX_TOTAL_PEER_NUM - 1)

// How long to listen on one channel for a gateway, which says hello every 100ms.
#define HELLO_WAIT_MS 250

typedef struct {
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  bool own;
  bool shared; // the firmware's, but the code may use it too
  bool keyed;
  uint8_t key[NUNUI_ESPNOW_KEY_LEN];
} peer_t;

static const uint8_t broadcast_mac[NUNUI_ESPNOW_MAC_LEN] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
// The primary key only encrypts the peers' keys to make the ones used in the
// air, so it need not be secret, but both sides must have the same. This is
// the one of ESP-IDF's example (docs/espnow.md).
static const uint8_t primary_key[NUNUI_ESPNOW_KEY_LEN + 1] = "pmk1234567890123";

static QueueHandle_t queue = NULL;
static bool started = false;
static bool needs_connection = true;
// Who uses it: the firmware (ESPNow_start), and a code (ESPNow_open). The
// Wi-Fi task reads them, to keep no messages that nobody will read.
static volatile bool firmware_uses = false;
static volatile bool code_uses = false;
static volatile bool looks_for_gateway = false;
static volatile uint32_t queue_dropped = 0;
// The sends are shared with the Wi-Fi task (on_send).
static espnow_sends_t sends;
static portMUX_TYPE sends_lock = portMUX_INITIALIZER_UNLOCKED;
// Only the Ruby task touches these.
static peer_t peers[MAX_PEERS];
static int peer_count = 0;
static espnow_inbox_t own_inbox = { .max = NUNUI_ESPNOW_OWN_INBOX_LENGTH };
static espnow_inbox_t code_inbox = { .max = NUNUI_ESPNOW_CODE_INBOX_LENGTH };
static espnow_heard_table_t heard;
static uint32_t inbox_dropped = 0;
static uint32_t rejected = 0;
static uint8_t send_buffer[NUNUI_ESPNOW_MAX_DATA];
// The gateway that was found last. No ssid: none yet.
static nunui_gateway_hello_t gateway;
static uint8_t gateway_espnow_key[NUNUI_ESPNOW_KEY_LEN];

static uint32_t
now_ms(void)
{
  return (uint32_t)(esp_timer_get_time() / 1000);
}

// Runs in the Wi-Fi task, so only copy the message.
static void
on_receive(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
  if (!firmware_uses && !code_uses && !looks_for_gateway) return;
  if (len <= 0 || len > NUNUI_ESPNOW_MAX_DATA) return;
  // The gateway goes on saying hello, which would push out what others said.
  if (!looks_for_gateway && nunui_gateway_is_hello(data, len)) return;
  // In PSRAM, as dozens of messages may wait for their reader.
  nunui_espnow_message_t *message =
    heap_caps_malloc_prefer(sizeof(nunui_espnow_message_t) + len, 2, MALLOC_CAP_SPIRAM, MALLOC_CAP_DEFAULT);
  if (!message) {
    queue_dropped++;
    return;
  }
  message->next = NULL;
  memcpy(message->mac, info->src_addr, NUNUI_ESPNOW_MAC_LEN);
  message->secure = false;
  message->rssi = info->rx_ctrl ? info->rx_ctrl->rssi : 0;
  message->at_ms = now_ms();
  message->len = len;
  memcpy(message->data, data, len);
  // Only this task sends, so there is room after one is taken out.
  nunui_espnow_message_t *oldest;
  while (xQueueSend(queue, &message, 0) != pdTRUE) {
    if (xQueueReceive(queue, &oldest, 0) == pdTRUE) {
      free(oldest);
      queue_dropped++;
    }
  }
}

// Runs in the Wi-Fi task. Unicast is delivered once the peer has
// acknowledged it (after ESP-NOW's own retries); broadcast always is.
static void
on_send(const esp_now_send_info_t *tx_info, esp_now_send_status_t status)
{
  if (!tx_info || !tx_info->des_addr) return;
  uint32_t now = now_ms();
  portENTER_CRITICAL(&sends_lock);
  espnow_sends_result(&sends, tx_info->des_addr, status == ESP_NOW_SEND_SUCCESS, now);
  portEXIT_CRITICAL(&sends_lock);
}

static bool
is_broadcast(const uint8_t *mac)
{
  return memcmp(mac, broadcast_mac, NUNUI_ESPNOW_MAC_LEN) == 0;
}

static peer_t *
find_peer(const uint8_t *mac)
{
  for (int i = 0; i < peer_count; i++) {
    if (memcmp(peers[i].mac, mac, NUNUI_ESPNOW_MAC_LEN) == 0) return &peers[i];
  }
  return NULL;
}

static bool
make_tag(const uint8_t *key, const uint8_t *data, size_t len, uint8_t *tag)
{
  uint8_t full[32];
  const mbedtls_md_info_t *sha256 = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!sha256 || mbedtls_md_hmac(sha256, key, NUNUI_ESPNOW_KEY_LEN, data, len, full) != 0) return false;
  memcpy(tag, full, NUNUI_ESPNOW_TAG_LEN);
  return true;
}

// Compares in constant time, so that the time does not tell how much matched.
static bool
tag_matches(const uint8_t *key, const uint8_t *data, size_t len, const uint8_t *tag)
{
  uint8_t expected[NUNUI_ESPNOW_TAG_LEN];
  if (!make_tag(key, data, len, expected)) return false;
  uint8_t diff = 0;
  for (int i = 0; i < NUNUI_ESPNOW_TAG_LEN; i++) diff |= expected[i] ^ tag[i];
  return diff == 0;
}

// Whether the message is the firmware's own rather than the code's. Another nui
// that the code has added sends its voice for its relay board too, and the
// gateway talks with both.
static bool
is_own(const nunui_espnow_message_t *message, const peer_t *peer)
{
  if (peer && peer->own && !peer->shared) return true;
  const int prefix = sizeof(NUNUI_ESPNOW_OWN_PREFIX) - 1;
  return message->len >= prefix && memcmp(message->data, NUNUI_ESPNOW_OWN_PREFIX, prefix) == 0;
}

// Moves what came to the inbox of its reader, and drops what has none or
// whose tag does not check. Called before the peers change too, as a message
// is checked against the peers of when it came.
static void
sort_received(void)
{
  nunui_espnow_message_t *message;
  while (queue && xQueueReceive(queue, &message, 0) == pdTRUE) {
    const peer_t *peer = find_peer(message->mac);
    if (peer && peer->keyed) {
      int len = message->len - NUNUI_ESPNOW_TAG_LEN;
      if (len < 0 || !tag_matches(peer->key, message->data, len, message->data + len)) {
        rejected++;
        free(message);
        continue;
      }
      message->len = len;
      message->secure = true;
    }
    if (is_own(message, peer)) {
      if (firmware_uses) {
        inbox_dropped += espnow_inbox_push(&own_inbox, message);
      } else {
        free(message);
      }
    } else if (code_uses) {
      espnow_heard_note(&heard, message->mac, message->rssi, message->at_ms);
      inbox_dropped += espnow_inbox_push(&code_inbox, message);
    } else {
      free(message);
    }
  }
}

static int
start(void)
{
  if (started) return 0;
  if (!queue) {
    queue = xQueueCreate(NUNUI_ESPNOW_QUEUE_LENGTH, sizeof(nunui_espnow_message_t *));
    if (!queue) return -1;
  }
  esp_err_t err = esp_now_init();
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_init: %s", esp_err_to_name(err));
    return -2;
  }
  esp_now_peer_info_t broadcast = { .channel = 0, .ifidx = WIFI_IF_STA, .encrypt = false };
  memcpy(broadcast.peer_addr, broadcast_mac, NUNUI_ESPNOW_MAC_LEN);
  if ((err = esp_now_register_recv_cb(on_receive)) != ESP_OK ||
      (err = esp_now_register_send_cb(on_send)) != ESP_OK ||
      (err = esp_now_set_pmk(primary_key)) != ESP_OK ||
      (err = esp_now_add_peer(&broadcast)) != ESP_OK) {
    ESP_LOGE(TAG, "could not set up ESP-NOW: %s", esp_err_to_name(err));
    esp_now_deinit();
    return -3;
  }
  started = true;
  uint32_t version = 0;
  esp_now_get_version(&version);
  ESP_LOGI(TAG, "started (version %lu, channel %d)", (unsigned long)version, ESPNow_channel());
  return 0;
}

int
ESPNow_start(void)
{
  int err = start();
  if (err == 0) firmware_uses = true;
  return err;
}

int
ESPNow_open(void)
{
  if (code_uses) return 0;
  // Drops what came for the code before this one.
  sort_received();
  int err = start();
  if (err == 0) code_uses = true;
  return err;
}

void
ESPNow_close(void)
{
  if (!code_uses) return;
  code_uses = false;
  sort_received();
  int kept = 0;
  for (int i = 0; i < peer_count; i++) {
    if (peers[i].own) {
      peers[kept++] = peers[i];
    } else {
      esp_now_del_peer(peers[i].mac);
    }
  }
  peer_count = kept;
  espnow_inbox_clear(&code_inbox);
  heard.count = 0;
  if (!firmware_uses) {
    // While it runs, the radio stays on to hear the others.
    esp_now_deinit();
    started = false;
    portENTER_CRITICAL(&sends_lock);
    espnow_sends_forget(&sends);
    portEXIT_CRITICAL(&sends_lock);
  }
}

void
ESPNow_without_connection(void)
{
  needs_connection = false;
}

bool
ESPNow_active(void)
{
  wifi_ap_record_t ap;
  return started && (!needs_connection || esp_wifi_sta_get_ap_info(&ap) == ESP_OK);
}

int
ESPNow_add_peer(const uint8_t *mac, const uint8_t *key, bool own)
{
  if (!started) return -1;
  if (is_broadcast(mac)) return key ? -2 : 0;
  sort_received();
  peer_t *peer = find_peer(mac);
  if (peer && peer->own && !own) return -4;
  if (key && !own) {
    int keyed = 0;
    for (int i = 0; i < peer_count; i++) {
      if (peers[i].keyed && !peers[i].own && &peers[i] != peer) keyed++;
    }
    if (keyed >= NUNUI_ESPNOW_MAX_KEYED) return -3;
  }
  if (!peer && peer_count >= MAX_PEERS) return -3;
  esp_now_peer_info_t info = {
    .channel = 0, // the station's channel
    .ifidx = WIFI_IF_STA,
    .encrypt = key != NULL,
  };
  memcpy(info.peer_addr, mac, NUNUI_ESPNOW_MAC_LEN);
  if (key) memcpy(info.lmk, key, NUNUI_ESPNOW_KEY_LEN);
  esp_err_t err = peer ? esp_now_mod_peer(&info) : esp_now_add_peer(&info);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "add peer: %s", esp_err_to_name(err));
    return err == ESP_ERR_ESPNOW_FULL ? -3 : -2;
  }
  if (!peer) peer = &peers[peer_count++];
  memcpy(peer->mac, mac, NUNUI_ESPNOW_MAC_LEN);
  peer->own = own;
  peer->shared = false;
  peer->keyed = key != NULL;
  if (key) memcpy(peer->key, key, NUNUI_ESPNOW_KEY_LEN);
  return 0;
}

bool
ESPNow_del_peer(const uint8_t *mac)
{
  sort_received();
  peer_t *peer = find_peer(mac);
  if (!peer || peer->own) return false;
  esp_now_del_peer(mac);
  *peer = peers[--peer_count];
  return true;
}

// Waits on this channel for the hello of a gateway that relays.
static bool
hear_gateway(const uint8_t *key, nunui_gateway_hello_t *hello)
{
  uint32_t started_ms = now_ms();
  uint32_t passed;
  while ((passed = now_ms() - started_ms) < HELLO_WAIT_MS) {
    nunui_espnow_message_t *message;
    if (xQueueReceive(queue, &message, pdMS_TO_TICKS(HELLO_WAIT_MS - passed) + 1) != pdTRUE) continue;
    bool found = nunui_gateway_hello_read(key, message->mac, message->data, message->len, hello);
    free(message);
    if (found && hello->relaying) return true;
  }
  return false;
}

bool
ESPNow_find_gateway(const uint8_t *key, char *ssid, char *password)
{
  // Those of the most access points first.
  static const uint8_t channels[] = { 1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10 };
  if (started) return false;
  wifi_ap_record_t ap;
  if (esp_wifi_start() != ESP_OK || esp_wifi_sta_get_ap_info(&ap) == ESP_OK) return false;
  // A connection that timed out may still be trying, and holds the channel.
  esp_wifi_disconnect();
  if (start() != 0) return false;
  looks_for_gateway = true;
  nunui_gateway_hello_t hello;
  bool found = false;
  for (size_t i = 0; i < sizeof(channels) && !found; i++) {
    if (esp_wifi_set_channel(channels[i], WIFI_SECOND_CHAN_NONE) != ESP_OK) continue;
    found = hear_gateway(key, &hello);
  }
  looks_for_gateway = false;
  esp_now_deinit();
  started = false;
  nunui_espnow_message_t *message;
  while (xQueueReceive(queue, &message, 0) == pdTRUE) free(message);

  if (!found || !nunui_gateway_password(key, hello.ssid, password) ||
      !nunui_gateway_espnow_key(key, gateway_espnow_key)) {
    return false;
  }
  gateway = hello;
  strcpy(ssid, hello.ssid);
  return true;
}

bool
ESPNow_on_gateway(void)
{
  wifi_ap_record_t ap;
  return gateway.ssid[0] != '\0' && esp_wifi_sta_get_ap_info(&ap) == ESP_OK &&
         strncmp((const char *)ap.ssid, gateway.ssid, sizeof(gateway.ssid)) == 0;
}

bool
ESPNow_gateway_takes_voice(void)
{
  return ESPNow_on_gateway() && gateway.takes_voice;
}

int
ESPNow_add_gateway(uint8_t *mac, bool own)
{
  if (!ESPNow_on_gateway()) return 0;
  peer_t *peer = find_peer(gateway.mac);
  // The code uses the firmware's, which has the same key.
  if (own || !peer || !peer->shared) {
    int err = ESPNow_add_peer(gateway.mac, gateway_espnow_key, own);
    if (err < 0) return err;
    if (own) find_peer(gateway.mac)->shared = true;
  }
  memcpy(mac, gateway.mac, NUNUI_ESPNOW_MAC_LEN);
  return 1;
}

// All that goes out must have a ticket, or its result would be taken for that
// of another send to the address. Returns ESP_ERR_NOT_FINISHED, and sends
// nothing, while the result of the last one to the address has not come.
static esp_err_t
send_tracked(const uint8_t *mac, const uint8_t *data, size_t len, uint32_t *ticket)
{
  uint32_t now = now_ms();
  portENTER_CRITICAL(&sends_lock);
  *ticket = espnow_sends_begin(&sends, mac, now);
  portEXIT_CRITICAL(&sends_lock);
  if (*ticket == 0) return ESP_ERR_NOT_FINISHED;
  // ESP-NOW copies the data before it returns.
  esp_err_t err = esp_now_send(mac, data, len);
  if (err != ESP_OK) {
    portENTER_CRITICAL(&sends_lock);
    espnow_sends_cancel(&sends, *ticket);
    portEXIT_CRITICAL(&sends_lock);
  }
  return err;
}

int
ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len, uint32_t *ticket)
{
  if (!started) return -1;
  const peer_t *peer = find_peer(mac);
  if (!peer && !is_broadcast(mac)) return -5;
  const uint8_t *out = data;
  if (peer && peer->keyed) {
    if (len + NUNUI_ESPNOW_TAG_LEN > NUNUI_ESPNOW_MAX_DATA) return -3;
    memcpy(send_buffer, data, len);
    if (!make_tag(peer->key, data, len, send_buffer + len)) return -4;
    out = send_buffer;
    len += NUNUI_ESPNOW_TAG_LEN;
  } else if (len > NUNUI_ESPNOW_MAX_DATA) {
    return -3;
  }
  esp_err_t err = send_tracked(mac, out, len, ticket);
  if (err == ESP_ERR_NOT_FINISHED) return -6;
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "send: %s", esp_err_to_name(err));
    return -2;
  }
  return 0;
}

bool
ESPNow_broadcast(const uint8_t *data, size_t len)
{
  uint32_t ticket;
  return started && send_tracked(broadcast_mac, data, len, &ticket) == ESP_OK;
}

int
ESPNow_delivery(uint32_t ticket)
{
  uint32_t now = now_ms();
  portENTER_CRITICAL(&sends_lock);
  int result = espnow_sends_delivery(&sends, ticket, now);
  portEXIT_CRITICAL(&sends_lock);
  return result;
}

const nunui_espnow_message_t *
ESPNow_peek(const uint8_t *mac, bool own)
{
  sort_received();
  return espnow_inbox_find(own ? &own_inbox : &code_inbox, mac);
}

void
ESPNow_pop(const nunui_espnow_message_t *message, bool own)
{
  espnow_inbox_remove(own ? &own_inbox : &code_inbox, message);
}

int
ESPNow_heard(const nunui_espnow_heard_t **entries)
{
  sort_received();
  *entries = heard.entries;
  return heard.count;
}

const nunui_espnow_heard_t *
ESPNow_heard_from(const uint8_t *mac)
{
  sort_received();
  return espnow_heard_find(&heard, mac);
}

uint32_t
ESPNow_dropped(void)
{
  return queue_dropped + inbox_dropped;
}

uint32_t
ESPNow_rejected(void)
{
  return rejected;
}

int
ESPNow_own_mac(uint8_t *mac)
{
  return esp_wifi_get_mac(WIFI_IF_STA, mac) == ESP_OK ? 0 : -1;
}

int
ESPNow_channel(void)
{
  uint8_t primary = 0;
  wifi_second_chan_t second;
  if (esp_wifi_get_channel(&primary, &second) != ESP_OK) return 0;
  return primary;
}
