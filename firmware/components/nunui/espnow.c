#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "esp_now.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#include "nunui_espnow.h"

static const char *TAG = "espnow";

// What the Wi-Fi task received, until Ruby takes it. A line of speech takes
// seconds to say, so a few are plenty.
#define QUEUE_LENGTH 16

typedef struct {
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  bool broadcast;
  int len;
  uint8_t data[];
} message_t;

static const uint8_t broadcast_mac[NUNUI_ESPNOW_MAC_LEN] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
static QueueHandle_t queue = NULL;
static bool started = false;
static bool pmk_set = false;
static volatile uint32_t dropped = 0;

// Runs in the Wi-Fi task, so only copy the message.
static void
on_receive(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
  if (len <= 0 || len > NUNUI_ESPNOW_MAX_DATA) return;
  message_t *message = malloc(sizeof(message_t) + len);
  if (!message) {
    dropped++;
    return;
  }
  memcpy(message->mac, info->src_addr, NUNUI_ESPNOW_MAC_LEN);
  message->broadcast = memcmp(info->des_addr, broadcast_mac, NUNUI_ESPNOW_MAC_LEN) == 0;
  message->len = len;
  memcpy(message->data, data, len);
  if (xQueueSend(queue, &message, 0) != pdTRUE) {
    free(message);
    dropped++;
  }
}

int
ESPNow_start(void)
{
  if (started) return 0;
  if (!queue) {
    queue = xQueueCreate(QUEUE_LENGTH, sizeof(message_t *));
    if (!queue) return -1;
  }
  esp_err_t err = esp_now_init();
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_init: %s", esp_err_to_name(err));
    return -2;
  }
  err = esp_now_register_recv_cb(on_receive);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "esp_now_register_recv_cb: %s", esp_err_to_name(err));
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
  if (key) {
    // The primary key encrypts the peer's key in the air. Both sides use the
    // same key for both, so that one key in /etc/nui.json is all it takes.
    if (!pmk_set) {
      esp_now_set_pmk(key);
      pmk_set = true;
    }
    memcpy(peer.lmk, key, NUNUI_ESPNOW_KEY_LEN);
  }
  esp_err_t err = esp_now_is_peer_exist(mac) ? esp_now_mod_peer(&peer) : esp_now_add_peer(&peer);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "add peer: %s", esp_err_to_name(err));
    return -2;
  }
  return 0;
}

int
ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len)
{
  if (!started) return -1;
  esp_err_t err = esp_now_send(mac, data, len);
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "send: %s", esp_err_to_name(err));
    return -2;
  }
  return 0;
}

int
ESPNow_receive(uint8_t *mac, uint8_t *data, bool *broadcast)
{
  message_t *message;
  if (!queue || xQueueReceive(queue, &message, 0) != pdTRUE) return -1;
  int len = message->len;
  memcpy(mac, message->mac, NUNUI_ESPNOW_MAC_LEN);
  *broadcast = message->broadcast;
  memcpy(data, message->data, len);
  free(message);
  return len;
}

uint32_t
ESPNow_dropped(void)
{
  return dropped;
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
