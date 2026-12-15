#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"

#include "nunui_wifi_power.h"

#define RETRY_FIRST_MS 1000
#define RETRY_MAX_MS   10000
// How long an associated station waits for an address before it leaves and
// tries again, as when the access point is back but its DHCP is not yet.
#define ADDRESS_WAIT_MS 15000

static const char *TAG = "nunui_wifi";

// The timers only post these, so that all the state below is touched in the
// default event loop task alone.
ESP_EVENT_DEFINE_BASE(NUNUI_WIFI_EVENT);
enum {
  NUNUI_WIFI_CHECK,      // keep_connected was called
  NUNUI_WIFI_RETRY,      // retry_timer fired
  NUNUI_WIFI_NO_ADDRESS, // address_timer fired
};

static bool keeping = false;
static esp_timer_handle_t retry_timer = NULL;
static esp_timer_handle_t address_timer = NULL;
// 0 until a try has failed: the first try follows the loss at once.
static uint32_t retry_ms = 0;
// When the station associated or lost its address, waiting for one.
static int64_t waiting_since = 0;
static bool has_address = false;
// Read from the Ruby task too.
static volatile bool lost = false;
static volatile int reconnects = 0;

int
WiFiPower_set_save(bool save)
{
  return esp_wifi_set_ps(save ? WIFI_PS_MIN_MODEM : WIFI_PS_NONE) == ESP_OK ? 0 : -1;
}

// Runs in the esp_timer task: hands the work to the event loop task.
static void
post_from_timer(void *arg)
{
  int32_t id = (int32_t)(intptr_t)arg;
  if (esp_event_post(NUNUI_WIFI_EVENT, id, NULL, 0, pdMS_TO_TICKS(100)) == ESP_OK) return;
  // The loop is full: ask again shortly rather than drop the try.
  esp_timer_handle_t timer = id == NUNUI_WIFI_RETRY ? retry_timer : address_timer;
  esp_timer_start_once(timer, 100 * 1000);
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
connect_again(void)
{
  esp_err_t ret = esp_wifi_connect();
  if (ret == ESP_OK) return;
  ESP_LOGW(TAG, "esp_wifi_connect failed: %s", esp_err_to_name(ret));
  // Wi-Fi was stopped, with Network::WiFi.disconnect: nothing to connect with.
  if (ret == ESP_ERR_WIFI_NOT_STARTED || ret == ESP_ERR_WIFI_NOT_INIT) return;
  try_later();
}

static void
set_lost(void)
{
  lost = true;
  has_address = false;
}

// Associated, or still associated after the address was lost: waits for an
// address, and leaves if none comes, which goes on with the tries.
static void
wait_for_address(void)
{
  has_address = false;
  waiting_since = esp_timer_get_time();
  esp_timer_stop(address_timer);
  esp_timer_start_once(address_timer, (uint64_t)ADDRESS_WAIT_MS * 1000);
}

static void
on_no_address(void)
{
  if (has_address) return;
  // From an earlier wait: the timer for this one fires later.
  if (esp_timer_get_time() - waiting_since < (int64_t)ADDRESS_WAIT_MS * 1000) return;
  // Not associated: a try is going on, or the retry timer will start one.
  wifi_ap_record_t ap;
  if (esp_wifi_sta_get_ap_info(&ap) != ESP_OK) return;
  ESP_LOGW(TAG, "no address within %d ms: leaving to try again", ADDRESS_WAIT_MS);
  set_lost();
  // Ends in WIFI_EVENT_STA_DISCONNECTED, which tries again.
  esp_wifi_disconnect();
}

static void
on_disconnected(wifi_event_sta_disconnected_t *event)
{
  // The driver moves to another access point by itself.
  if (event->reason == WIFI_REASON_ROAMING) return;
  esp_timer_stop(address_timer);
  set_lost();
  if (retry_ms == 0) {
    retry_ms = RETRY_FIRST_MS;
    connect_again();
  } else {
    try_later();
  }
}

static void
on_got_address(void)
{
  esp_timer_stop(retry_timer);
  esp_timer_stop(address_timer);
  retry_ms = 0;
  has_address = true;
  if (lost) {
    lost = false;
    reconnects++;
  }
}

static bool
netif_has_address(void)
{
  esp_netif_t *netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
  esp_netif_ip_info_t ip;
  return netif && esp_netif_get_ip_info(netif, &ip) == ESP_OK && ip.ip.addr != 0;
}

// Lost before the handler was there: no event will tell.
static void
check_now(void)
{
  wifi_ap_record_t ap;
  if (esp_wifi_sta_get_ap_info(&ap) != ESP_OK) {
    set_lost();
    retry_ms = RETRY_FIRST_MS;
    connect_again();
  } else if (netif_has_address()) {
    has_address = true;
  } else {
    set_lost();
    wait_for_address();
  }
}

static void
on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
  if (base == WIFI_EVENT) {
    if (id == WIFI_EVENT_STA_DISCONNECTED) {
      on_disconnected((wifi_event_sta_disconnected_t *)data);
    } else if (id == WIFI_EVENT_STA_CONNECTED) {
      // A roam keeps the address and may get no IP_EVENT_STA_GOT_IP.
      if (!netif_has_address()) wait_for_address();
    }
  } else if (base == IP_EVENT) {
    if (id == IP_EVENT_STA_GOT_IP) {
      on_got_address();
    } else if (id == IP_EVENT_STA_LOST_IP) {
      ESP_LOGW(TAG, "address lost");
      set_lost();
      wait_for_address();
    }
  } else if (base == NUNUI_WIFI_EVENT) {
    if (id == NUNUI_WIFI_CHECK) {
      check_now();
    } else if (id == NUNUI_WIFI_RETRY) {
      // Back since the timer fired.
      if (lost) connect_again();
    } else if (id == NUNUI_WIFI_NO_ADDRESS) {
      on_no_address();
    }
  }
}

static esp_err_t
register_handlers(void)
{
  static const struct { const esp_event_base_t *base; int32_t id; } events[] = {
    { &WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED },
    { &WIFI_EVENT, WIFI_EVENT_STA_CONNECTED },
    { &IP_EVENT, IP_EVENT_STA_GOT_IP },
    { &IP_EVENT, IP_EVENT_STA_LOST_IP },
    { &NUNUI_WIFI_EVENT, ESP_EVENT_ANY_ID },
  };
  const int n = sizeof(events) / sizeof(events[0]);
  for (int i = 0; i < n; i++) {
    esp_err_t ret = esp_event_handler_register(*events[i].base, events[i].id, &on_event, NULL);
    if (ret != ESP_OK) {
      while (i-- > 0) esp_event_handler_unregister(*events[i].base, events[i].id, &on_event);
      return ret;
    }
  }
  return ESP_OK;
}

int
WiFiPower_keep_connected(void)
{
  if (keeping) return 0;
  if (retry_timer == NULL) {
    const esp_timer_create_args_t args = {
      .callback = post_from_timer, .arg = (void *)(intptr_t)NUNUI_WIFI_RETRY, .name = "wifi_retry",
    };
    if (esp_timer_create(&args, &retry_timer) != ESP_OK) return -1;
  }
  if (address_timer == NULL) {
    const esp_timer_create_args_t args = {
      .callback = post_from_timer, .arg = (void *)(intptr_t)NUNUI_WIFI_NO_ADDRESS, .name = "wifi_address",
    };
    if (esp_timer_create(&args, &address_timer) != ESP_OK) return -1;
  }
  if (register_handlers() != ESP_OK) return -1;
  keeping = true;
  // Checked in the event loop task, like everything else here.
  if (esp_event_post(NUNUI_WIFI_EVENT, NUNUI_WIFI_CHECK, NULL, 0, portMAX_DELAY) != ESP_OK) return -1;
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
