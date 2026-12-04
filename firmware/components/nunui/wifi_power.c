#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"

#include "nunui_wifi_power.h"

#define RETRY_FIRST_MS 1000
#define RETRY_MAX_MS   10000

static const char *TAG = "nunui_wifi";

static bool keeping = false;
static esp_timer_handle_t retry_timer = NULL;
// 0 until a try has failed: the first try follows the loss at once.
static uint32_t retry_ms = 0;
static volatile bool lost = false;
static volatile int reconnects = 0;

int
WiFiPower_set_save(bool save)
{
  return esp_wifi_set_ps(save ? WIFI_PS_MIN_MODEM : WIFI_PS_NONE) == ESP_OK ? 0 : -1;
}

// Tries again after retry_ms, and waits longer the next time.
static void
try_later(void)
{
  if (retry_ms == 0) retry_ms = RETRY_FIRST_MS;
  // Fails only if the timer is running already, and then it is as wanted.
  if (esp_timer_start_once(retry_timer, (uint64_t)retry_ms * 1000) != ESP_OK) return;
  retry_ms = retry_ms * 2 > RETRY_MAX_MS ? RETRY_MAX_MS : retry_ms * 2;
}

// A try that fails later ends in another WIFI_EVENT_STA_DISCONNECTED, but one
// that fails here does not, so this asks for the next try itself.
static void
connect_again(void *arg)
{
  esp_err_t ret = esp_wifi_connect();
  if (ret == ESP_OK) return;
  ESP_LOGW(TAG, "esp_wifi_connect failed: %s", esp_err_to_name(ret));
  // Wi-Fi was stopped, with Network::WiFi.disconnect: nothing to connect with.
  if (ret == ESP_ERR_WIFI_NOT_STARTED || ret == ESP_ERR_WIFI_NOT_INIT) return;
  try_later();
}

// Each failed try ends in another WIFI_EVENT_STA_DISCONNECTED, so this goes on
// until the access point is back.
static void
on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
  if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
    wifi_event_sta_disconnected_t *event = (wifi_event_sta_disconnected_t *)data;
    // The driver moves to another access point by itself.
    if (event->reason == WIFI_REASON_ROAMING) return;
    lost = true;
    if (retry_ms == 0) {
      retry_ms = RETRY_FIRST_MS;
      connect_again(NULL);
    } else {
      try_later();
    }
  } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
    esp_timer_stop(retry_timer);
    retry_ms = 0;
    if (lost) {
      lost = false;
      reconnects++;
    }
  }
}

int
WiFiPower_keep_connected(void)
{
  if (keeping) return 0;
  const esp_timer_create_args_t args = { .callback = connect_again, .name = "wifi_retry" };
  if (retry_timer == NULL && esp_timer_create(&args, &retry_timer) != ESP_OK) return -1;
  if (esp_event_handler_register(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, &on_event, NULL) != ESP_OK) return -1;
  if (esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &on_event, NULL) != ESP_OK) {
    esp_event_handler_unregister(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, &on_event);
    return -1;
  }
  keeping = true;
  // Lost before the handler was there: no event will tell.
  wifi_ap_record_t ap;
  if (esp_wifi_sta_get_ap_info(&ap) != ESP_OK) {
    lost = true;
    retry_ms = RETRY_FIRST_MS;
    connect_again(NULL);
  }
  return 0;
}

bool
WiFiPower_lost(void)
{
  return lost;
}

int
WiFiPower_reconnects(void)
{
  return reconnects;
}
