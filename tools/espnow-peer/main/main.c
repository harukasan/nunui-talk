// The other side of firmware/app/home/bringup/espnow_bench.rb, for an ESP32-S3
// such as the AtomS3U. It waits on each Wi-Fi channel in turn for the nui's
// broadcast, goes to the channel it names (the next ones are heard too), and does what the nui asks:
//   bench hello <n>      (broadcast) go to channel n and back to no key, and
//                        answer "bench here"
//   echo:<data>          send <data> back
//   mode:<key>:<ms>      after "ok", use key 0 (none), 1 or 2; back after ms, 0 for never
//   forge:<n>            n messages without encryption or HMAC, then as before
//   badtag:<n>           n messages with a wrong HMAC
//   burst:<n>:<gap ms>   n messages "b<i>"
//   off:<ms>             Wi-Fi off for ms
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_now.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "mbedtls/md.h"
#include "nvs_flash.h"

static const char *TAG = "peer";

#define TAG_LEN 16
#define HOP_MS 300
#define LAST_CHANNEL 13
// Without a message from the nui for this long, it looks for it again.
#define FORGET_US (15 * 1000000LL)

static const uint8_t PMK[17] = "pmk1234567890123";
// For this test only, and the same as in espnow_bench.rb.
static const uint8_t KEYS[3][16] = {
  { 0 },
  { 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff },
  { 0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa, 0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00 },
};

typedef struct {
  uint8_t mac[6];
  bool broadcast;
  int len;
  uint8_t data[1470];
} message_t;

static QueueHandle_t queue;
static SemaphoreHandle_t sent;
static volatile bool delivered;
static uint8_t nui[6];
static bool found = false;
static int64_t heard_at = 0;
static int channel = 1;
static int key = 0;
static int next_key = 0;
static int64_t next_key_at = 0;

static void
on_receive(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
  if (len <= 0 || len > 1470) return;
  message_t *m = malloc(sizeof(message_t));
  if (!m) return;
  memcpy(m->mac, info->src_addr, 6);
  m->broadcast = info->des_addr[0] == 0xff;
  m->len = len;
  memcpy(m->data, data, len);
  if (xQueueSend(queue, &m, 0) != pdTRUE) free(m);
}

static void
on_send(const esp_now_send_info_t *info, esp_now_send_status_t status)
{
  delivered = status == ESP_NOW_SEND_SUCCESS;
  xSemaphoreGive(sent);
}

static void
set_peer(int k)
{
  esp_now_peer_info_t peer = { .channel = 0, .ifidx = WIFI_IF_STA, .encrypt = k > 0 };
  memcpy(peer.peer_addr, nui, 6);
  if (k > 0) memcpy(peer.lmk, KEYS[k], 16);
  ESP_ERROR_CHECK(esp_now_is_peer_exist(nui) ? esp_now_mod_peer(&peer) : esp_now_add_peer(&peer));
}

static void
start_radio(void)
{
  ESP_ERROR_CHECK(esp_wifi_start());
  ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
  ESP_ERROR_CHECK(esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE));
  ESP_ERROR_CHECK(esp_now_init());
  ESP_ERROR_CHECK(esp_now_register_recv_cb(on_receive));
  ESP_ERROR_CHECK(esp_now_register_send_cb(on_send));
  ESP_ERROR_CHECK(esp_now_set_pmk(PMK));
  if (found) set_peer(key);
}

static void
make_tag(const uint8_t *k, const uint8_t *data, size_t len, uint8_t *tag)
{
  uint8_t full[32];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), k, 16, data, len, full);
  memcpy(tag, full, TAG_LEN);
}

// Waits for the result, so that the callbacks keep their order.
static bool
send_raw(const uint8_t *data, size_t len)
{
  xSemaphoreTake(sent, 0);
  esp_err_t err = esp_now_send(nui, data, len);
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "send: %s", esp_err_to_name(err));
    return false;
  }
  return xSemaphoreTake(sent, pdMS_TO_TICKS(300)) == pdTRUE && delivered;
}

static bool
send_back(const uint8_t *data, size_t len, bool bad_tag)
{
  static uint8_t out[1470];
  if (key == 0) return send_raw(data, len);
  if (len + TAG_LEN > sizeof(out)) return false;
  memcpy(out, data, len);
  make_tag(KEYS[key], data, len, out + len);
  if (bad_tag) out[len] ^= 1;
  return send_raw(out, len + TAG_LEN);
}

static void
take(message_t *m)
{
  if (m->len >= 13 && m->broadcast && memcmp(m->data, "bench hello ", 12) == 0) {
    char number[4] = { 0 };
    memcpy(number, m->data + 12, m->len - 12 < 3 ? m->len - 12 : 3);
    int n = atoi(number);
    if (n < 1 || n > LAST_CHANNEL) return;
    int heard_on = channel;
    channel = n;
    ESP_ERROR_CHECK(esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE));
    memcpy(nui, m->mac, 6);
    found = true;
    heard_at = esp_timer_get_time();
    key = 0;
    next_key_at = 0;
    set_peer(0);
    ESP_LOGI(TAG, "heard the nui on channel %d, now on %d", heard_on, channel);
    send_back((const uint8_t *)"bench here", 10, false);
    return;
  }
  if (!found || m->broadcast || memcmp(m->mac, nui, 6) != 0) return;
  heard_at = esp_timer_get_time();
  int len = m->len;
  if (key > 0) {
    uint8_t tag[TAG_LEN];
    len -= TAG_LEN;
    if (len >= 0) make_tag(KEYS[key], m->data, len, tag);
    if (len < 0 || memcmp(tag, m->data + len, TAG_LEN) != 0) {
      ESP_LOGW(TAG, "wrong HMAC (%d bytes)", m->len);
      return;
    }
  }
  if (len >= 5 && memcmp(m->data, "echo:", 5) == 0) {
    if (len > 5 && !send_back(m->data + 5, len - 5, false)) ESP_LOGW(TAG, "echo of %d bytes lost", len - 5);
    return;
  }
  char text[64] = { 0 };
  memcpy(text, m->data, len < 63 ? len : 63);
  ESP_LOGI(TAG, "key %d: %s", key, text);
  int a = 0, b = 0;
  if (sscanf(text, "mode:%d:%d", &a, &b) == 2 && a >= 0 && a <= 2) {
    send_back((const uint8_t *)"ok", 2, false);
    int before = key;
    key = a;
    set_peer(key);
    next_key = before;
    next_key_at = b > 0 ? esp_timer_get_time() + (int64_t)b * 1000 : 0;
  } else if (sscanf(text, "forge:%d", &a) == 1) {
    set_peer(0);
    int ok = 0;
    for (int i = 0; i < a; i++) ok += send_raw((const uint8_t *)"forged message without a key", 28);
    set_peer(key);
    ESP_LOGI(TAG, "forged %d, %d acknowledged", a, ok);
  } else if (sscanf(text, "badtag:%d", &a) == 1) {
    for (int i = 0; i < a; i++) send_back((const uint8_t *)"bad tag", 7, true);
  } else if (sscanf(text, "burst:%d:%d", &a, &b) == 2) {
    int ok = 0;
    for (int i = 0; i < a; i++) {
      char t[16];
      ok += send_back((const uint8_t *)t, snprintf(t, sizeof(t), "b%d", i), false);
      if (b > 0) vTaskDelay(pdMS_TO_TICKS(b));
    }
    ESP_LOGI(TAG, "burst %d, %d acknowledged", a, ok);
  } else if (sscanf(text, "off:%d", &a) == 1) {
    esp_now_deinit();
    ESP_ERROR_CHECK(esp_wifi_stop());
    vTaskDelay(pdMS_TO_TICKS(a));
    start_radio();
    ESP_LOGI(TAG, "back on channel %d", channel);
  }
}

void
app_main(void)
{
  esp_err_t err = nvs_flash_init();
  if (err != ESP_OK) {
    ESP_ERROR_CHECK(nvs_flash_erase());
    ESP_ERROR_CHECK(nvs_flash_init());
  }
  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());
  wifi_init_config_t config = WIFI_INIT_CONFIG_DEFAULT();
  ESP_ERROR_CHECK(esp_wifi_init(&config));
  ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
  ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
  // For channels 12 and 13.
  ESP_ERROR_CHECK(esp_wifi_set_country_code("JP", false));
  queue = xQueueCreate(32, sizeof(message_t *));
  sent = xSemaphoreCreateBinary();
  start_radio();
  ESP_LOGI(TAG, "looking for the nui");
  while (true) {
    message_t *m;
    if (xQueueReceive(queue, &m, pdMS_TO_TICKS(found ? 20 : HOP_MS)) == pdTRUE) {
      take(m);
      free(m);
    } else if (!found) {
      channel = channel % LAST_CHANNEL + 1;
      ESP_ERROR_CHECK(esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE));
    }
    if (found && esp_timer_get_time() - heard_at > FORGET_US) {
      found = false;
      ESP_LOGI(TAG, "looking for the nui");
    }
    if (next_key_at && esp_timer_get_time() >= next_key_at) {
      next_key_at = 0;
      key = next_key;
      set_peer(key);
      ESP_LOGI(TAG, "back to key %d", key);
    }
  }
}
