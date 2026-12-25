#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "esp_now.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "mbedtls/md.h"

#include "nunui_espnow.h"

static const char *TAG = "espnow";

// What the Wi-Fi task received, until Ruby takes it. A line of speech takes
// seconds to say, so a few are plenty.
#define QUEUE_LENGTH 16
// Peers with a key. ESP-NOW encrypts for at most 7 by default.
#define MAX_KEYED_PEERS 7

typedef struct {
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  uint8_t key[NUNUI_ESPNOW_KEY_LEN];
} keyed_peer_t;

static const uint8_t broadcast_mac[NUNUI_ESPNOW_MAC_LEN] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
// The primary key only encrypts the peers' keys to make the ones used in the
// air, so it need not be secret, but both sides must have the same. This is
// the one of ESP-IDF's example.
static const uint8_t primary_key[NUNUI_ESPNOW_KEY_LEN + 1] = "pmk1234567890123";
static QueueHandle_t queue = NULL;
static bool started = false;
static volatile uint32_t dropped = 0;
static uint32_t rejected = 0;
// Sends that esp_now_send took, counted by the Ruby task, and the results that
// came for them (on_send, in the Wi-Fi task). The last result is the last
// send's once the two counts match.
static uint32_t sends = 0;
static volatile uint32_t results = 0;
static volatile bool last_delivered = false;
// Only the Ruby task touches these.
static keyed_peer_t keyed_peers[MAX_KEYED_PEERS];
static int keyed_count = 0;
static nunui_espnow_message_t *held = NULL;
static uint8_t send_buffer[NUNUI_ESPNOW_MAX_DATA];

// Runs in the Wi-Fi task, so only copy the message.
static void
on_receive(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
  if (len <= 0 || len > NUNUI_ESPNOW_MAX_DATA) return;
  nunui_espnow_message_t *message = malloc(sizeof(nunui_espnow_message_t) + len);
  if (!message) {
    dropped++;
    return;
  }
  memcpy(message->mac, info->src_addr, NUNUI_ESPNOW_MAC_LEN);
  message->secure = false;
  message->len = len;
  memcpy(message->data, data, len);
  if (xQueueSend(queue, &message, 0) != pdTRUE) {
    free(message);
    dropped++;
  }
}

// Runs in the Wi-Fi task. Unicast is delivered once the peer has
// acknowledged it (after ESP-NOW's own retries); broadcast always is.
static void
on_send(const esp_now_send_info_t *tx_info, esp_now_send_status_t status)
{
  last_delivered = status == ESP_NOW_SEND_SUCCESS;
  results++;
}

static const uint8_t *
key_of(const uint8_t *mac)
{
  for (int i = 0; i < keyed_count; i++) {
    if (memcmp(keyed_peers[i].mac, mac, NUNUI_ESPNOW_MAC_LEN) == 0) return keyed_peers[i].key;
  }
  return NULL;
}

static void
remember_key(const uint8_t *mac, const uint8_t *key)
{
  for (int i = 0; i < keyed_count; i++) {
    if (memcmp(keyed_peers[i].mac, mac, NUNUI_ESPNOW_MAC_LEN) == 0) {
      if (key) {
        memcpy(keyed_peers[i].key, key, NUNUI_ESPNOW_KEY_LEN);
      } else {
        keyed_peers[i] = keyed_peers[--keyed_count];
      }
      return;
    }
  }
  if (key && keyed_count < MAX_KEYED_PEERS) {
    memcpy(keyed_peers[keyed_count].mac, mac, NUNUI_ESPNOW_MAC_LEN);
    memcpy(keyed_peers[keyed_count].key, key, NUNUI_ESPNOW_KEY_LEN);
    keyed_count++;
  }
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

int
ESPNow_start(void)
{
  if (started) return 0;
  if (!queue) {
    queue = xQueueCreate(QUEUE_LENGTH, sizeof(nunui_espnow_message_t *));
    if (!queue) return -1;
  }
  esp_err_t err = esp_now_init();
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_init: %s", esp_err_to_name(err));
    return -2;
  }
  err = esp_now_set_pmk(primary_key);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_set_pmk: %s", esp_err_to_name(err));
    esp_now_deinit();
    return -3;
  }
  err = esp_now_register_recv_cb(on_receive);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_register_recv_cb: %s", esp_err_to_name(err));
    esp_now_deinit();
    return -3;
  }
  err = esp_now_register_send_cb(on_send);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_register_send_cb: %s", esp_err_to_name(err));
    esp_now_deinit();
    return -3;
  }
  started = true;
  int result = ESPNow_add_peer(broadcast_mac, NULL);
  uint32_t version = 0;
  esp_now_get_version(&version);
  ESP_LOGI(TAG, "started (version %lu, channel %d)", (unsigned long)version, ESPNow_channel());
  return result;
}

int
ESPNow_add_peer(const uint8_t *mac, const uint8_t *key)
{
  if (!started) return -1;
  esp_now_peer_info_t peer = {
    .channel = 0, // the station's channel
    .ifidx = WIFI_IF_STA,
    .encrypt = key != NULL,
  };
  memcpy(peer.peer_addr, mac, NUNUI_ESPNOW_MAC_LEN);
  if (key) memcpy(peer.lmk, key, NUNUI_ESPNOW_KEY_LEN);
  esp_err_t err = esp_now_is_peer_exist(mac) ? esp_now_mod_peer(&peer) : esp_now_add_peer(&peer);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "add peer: %s", esp_err_to_name(err));
    return -2;
  }
  remember_key(mac, key);
  return 0;
}

int
ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len)
{
  if (!started) return -1;
  const uint8_t *key = key_of(mac);
  const uint8_t *out = data;
  if (key) {
    if (len + NUNUI_ESPNOW_TAG_LEN > NUNUI_ESPNOW_MAX_DATA) return -3;
    memcpy(send_buffer, data, len);
    if (!make_tag(key, data, len, send_buffer + len)) return -4;
    out = send_buffer;
    len += NUNUI_ESPNOW_TAG_LEN;
  } else if (len > NUNUI_ESPNOW_MAX_DATA) {
    return -3;
  }
  // ESP-NOW copies the data before it returns.
  esp_err_t err = esp_now_send(mac, out, len);
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "send: %s", esp_err_to_name(err));
    return -2;
  }
  sends++;
  return 0;
}

int
ESPNow_delivery(void)
{
  if (results != sends) return 0;
  return last_delivered ? 1 : -1;
}

const nunui_espnow_message_t *
ESPNow_peek(void)
{
  while (!held) {
    nunui_espnow_message_t *message;
    if (!queue || xQueueReceive(queue, &message, 0) != pdTRUE) return NULL;
    const uint8_t *key = key_of(message->mac);
    if (key) {
      int len = message->len - NUNUI_ESPNOW_TAG_LEN;
      if (len < 0 || !tag_matches(key, message->data, len, message->data + len)) {
        rejected++;
        free(message);
        continue;
      }
      message->len = len;
      message->secure = true;
    }
    held = message;
  }
  return held;
}

void
ESPNow_pop(void)
{
  free(held);
  held = NULL;
}

uint32_t
ESPNow_dropped(void)
{
  return dropped;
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
