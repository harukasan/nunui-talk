// Broadcasts over ESP-NOW who the gateway is, so that the nui finds it. What
// goes out is in common/components/nunui-espnow/gateway_core.c.
#include <string.h>

#include "esp_check.h"
#include "esp_mac.h"
#include "esp_now.h"
#include "esp_timer.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_private/wifi_os_adapter.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nunui_gateway.h"

#include "gateway_internal.h"
#include "nunui_gateway_core.h"

// The nui listens for 250ms on each channel.
#define INTERVAL_US (100 * 1000)

static const char *TAG = "nunui_hello";

static esp_timer_handle_t timer = NULL;
static uint8_t key[NUNUI_GATEWAY_KEY_LEN];
static nunui_gateway_hello_t hello;

// Diagnostics of the send that hangs. Not for main.
extern volatile bool diag_lock;
extern volatile uint32_t diag_done;
extern volatile uint32_t diag_done_unicast;
extern void *g_wifi_global_lock;
// Wi-Fi's transmit list, as ieee80211_post_hmac_tx uses it.
extern struct {
  uint8_t *head;
  uint8_t **tail;
} s_tx_cacheq;
#define NEXT(eb) (*(uint8_t **)((eb) + 40))

static volatile uint32_t diag_ok, diag_no_mem, diag_other, diag_broken, diag_no_mem_row;
static volatile int diag_length, diag_longest;
static volatile bool diag_dump = false;
static volatile int diag_burst;
static volatile int64_t diag_last_ok;

static void
diag_count(esp_err_t err)
{
  if (err == ESP_OK) {
    diag_ok++;
    diag_last_ok = esp_timer_get_time();
    diag_no_mem_row = 0;
  } else if (err == ESP_ERR_ESPNOW_NO_MEM) {
    diag_no_mem++;
    diag_no_mem_row++;
  } else {
    diag_other++;
  }
}

static void
diag_sent(esp_err_t err)
{
  diag_count(err);
  g_wifi_osi_funcs._mutex_lock(g_wifi_global_lock);
  int length = 0;
  uint8_t *eb = s_tx_cacheq.head;
  uint8_t **tail = &s_tx_cacheq.head;
  while (eb && length < 100) {
    tail = &NEXT(eb);
    eb = NEXT(eb);
    length++;
  }
  if (tail != s_tx_cacheq.tail) diag_broken++;
  g_wifi_osi_funcs._mutex_unlock(g_wifi_global_lock);
  diag_length = length;
  if (length > diag_longest) diag_longest = length;
}

static void
diag_line(void)
{
  ESP_LOGW("diag", "lock %d hello ok %lu done %lu (missing %ld) no_mem %lu other %lu, unicast done %lu, list %d longest %d broken %lu, heap %u",
           diag_lock, diag_ok, diag_done, (long)(diag_ok - diag_done), diag_no_mem, diag_other, diag_done_unicast,
           diag_length, diag_longest, diag_broken, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
}

static void
diag_task(void *arg)
{
  bool stuck = false;
  for (int i = 0;; i++) {
    vTaskDelay(pdMS_TO_TICKS(500));
    if (i % 20 == 0) diag_line();
    bool now_stuck = diag_last_ok && esp_timer_get_time() - diag_last_ok > 3000000;
    if (now_stuck != stuck || diag_dump) {
      ESP_LOGW("diag", "%s", now_stuck ? "STUCK" : stuck ? "GOES AGAIN" : "dump");
      diag_line();
      esp_wifi_statis_dump(WIFI_STATIS_ALL);
      diag_dump = false;
      stuck = now_stuck;
    }
  }
}

// Sends from core 1, right after each other, so that they meet Wi-Fi's task on
// core 0 taking the one before off the list.
static void
diag_burst_task(void *arg)
{
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(10));
    int burst = diag_burst;
    if (!burst) continue;
    static const uint8_t broadcast[6] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
    // As long as a hello, but nobody takes it for one.
    static const uint8_t data[NUNUI_GATEWAY_HELLO_MAX] = { 'd', 'i', 'a', 'g' };
    size_t len = sizeof(data);
    for (int i = 0; i < burst; i++) diag_count(esp_now_send(broadcast, data, len));
  }
}

void
Gateway_diag(int lock, int hello_ms, bool dump, int burst)
{
  if (burst >= 0) diag_burst = burst;
  if (lock >= 0) diag_lock = lock;
  if (hello_ms > 0 && timer) {
    esp_timer_stop(timer);
    esp_timer_start_periodic(timer, hello_ms * 1000);
  }
  if (dump) diag_dump = true;
  diag_line();
}

static void
send_hello(void *arg)
{
  static const uint8_t broadcast[6] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
  uint8_t data[NUNUI_GATEWAY_HELLO_MAX];
  hello.relaying = relay_is_up();
  hello.number++;
  size_t len = nunui_gateway_hello_write(key, &hello, data);
  if (len) diag_sent(esp_now_send(broadcast, data, len));
}

esp_err_t
hello_start(const uint8_t *new_key, const char *ssid, uint8_t channel)
{
  if (timer) {
    // A callback that already runs may still send one with the old key.
    esp_timer_stop(timer);
  } else {
    const esp_timer_create_args_t args = { .callback = send_hello, .name = "nunui_hello" };
    xTaskCreate(diag_task, "diag", 4096, NULL, 2, NULL);
    xTaskCreatePinnedToCore(diag_burst_task, "burst", 4096, NULL, 5, NULL, 1);
    ESP_RETURN_ON_ERROR(esp_timer_create(&args, &timer), TAG, "timer");
  }
  memcpy(key, new_key, sizeof(key));
  strlcpy(hello.ssid, ssid, sizeof(hello.ssid));
  hello.channel = channel;
  esp_read_mac(hello.mac, ESP_MAC_WIFI_STA);
  return esp_timer_start_periodic(timer, INTERVAL_US);
}
