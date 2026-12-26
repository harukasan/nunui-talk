// Wi-Fi: an access point for the nui while the computer relays, whose clients go
// out through ether.c with their addresses translated (NAPT).
//
// After relay_init, all that changes the state below runs in the default event
// loop's task. Ruby's task only leaves a new configuration for it, and reads.
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#include "esp_check.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_random.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"

#include "gateway_internal.h"
#include "nunui_espnow.h"
#include "nunui_gateway.h"
#include "nunui_gateway_core.h"

// The nui's side of the network. passt.rb has the computer's side, 10.77.0.0/24.
#define AP_ADDRESS ESP_IP4TOADDR(10, 77, 1, 1)
#define AP_NETMASK ESP_IP4TOADDR(255, 255, 255, 0)
// The keys of the access point's clients and of ESP-NOW's peers share the
// radio's few places for keys.
#define AP_CLIENTS_MAX 4
#define EVENTS_MAX 16

static const char *TAG = "nunui_relay";

ESP_EVENT_DEFINE_BASE(NUNUI_RELAY_EVENT);
enum { NUNUI_RELAY_CONFIGURE };

static esp_netif_t *ether = NULL;
static esp_netif_t *ap = NULL;
static QueueHandle_t events = NULL;

// What Gateway_start asks for, under config_lock.
static SemaphoreHandle_t config_lock = NULL;
static wifi_config_t ap_config;
static char ssid[33];
static uint8_t espnow_key[NUNUI_ESPNOW_KEY_LEN];

static bool configured = false;
static volatile bool ready = false; // passt gave us an address
static volatile bool ap_failed = false; // the last time that it was to be up

static void
tell(gateway_event_type_t type, const uint8_t *mac)
{
  gateway_event_t event = { .type = type };
  if (mac) memcpy(event.mac, mac, sizeof(event.mac));
  // When Ruby does not take them (someone uses the shell), the newest are lost.
  xQueueSend(events, &event, 0);
}

// Puts the access point up or takes it down, as the state wants it.
static void
apply(void)
{
  wifi_mode_t mode;
  if (esp_wifi_get_mode(&mode) != ESP_OK) return;
  bool is_up = mode == WIFI_MODE_APSTA;
  bool want_up = configured && ready;
  esp_err_t err = ESP_OK;
  ap_failed = false;
  if (want_up) {
    xSemaphoreTake(config_lock, portMAX_DELAY);
    wifi_config_t config = ap_config;
    xSemaphoreGive(config_lock);
    if (!is_up) err = esp_wifi_set_mode(WIFI_MODE_APSTA);
    // With a new password or channel, this makes the clients connect again.
    if (err == ESP_OK) err = esp_wifi_set_config(WIFI_IF_AP, &config);
    if (err != ESP_OK) {
      // Its settings are not those that everyone else has now.
      want_up = false;
      ap_failed = true;
      esp_wifi_set_mode(WIFI_MODE_STA);
    }
  } else if (is_up) {
    err = esp_wifi_set_mode(WIFI_MODE_STA);
    if (err != ESP_OK) want_up = true;
  }
  if (err != ESP_OK) ESP_LOGE(TAG, "access point: %s", esp_err_to_name(err));
  if (want_up != is_up) tell(want_up ? GATEWAY_EVENT_RELAY_UP : GATEWAY_EVENT_RELAY_DOWN, NULL);
}

// The access point's interface is up. Its clients get the DNS server that passt
// gave us, which is the computer's.
static void
on_ap_start(void)
{
  esp_netif_dhcps_stop(ap);
  esp_netif_dns_info_t dns;
  uint8_t offer = 0x02; // OFFER_DNS of lwIP's dhcpserver
  if (esp_netif_get_dns_info(ether, ESP_NETIF_DNS_MAIN, &dns) != ESP_OK ||
      esp_netif_dhcps_option(ap, ESP_NETIF_OP_SET, ESP_NETIF_DOMAIN_NAME_SERVER, &offer, sizeof(offer)) != ESP_OK ||
      esp_netif_set_dns_info(ap, ESP_NETIF_DNS_MAIN, &dns) != ESP_OK) {
    ESP_LOGE(TAG, "no DNS server for the clients");
  }
  esp_netif_dhcps_start(ap);
  if (esp_netif_napt_enable(ap) != ESP_OK) ESP_LOGE(TAG, "NAPT is not on");
}

static void
on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
  if (base == NUNUI_ETHER_EVENT) {
    if (id == NUNUI_ETHER_UP) {
      esp_netif_action_connected(ether, NULL, 0, NULL);
    } else {
      esp_netif_action_disconnected(ether, NULL, 0, NULL);
      ready = false;
      apply();
    }
  } else if (base == IP_EVENT) {
    if (id == IP_EVENT_ETH_GOT_IP) {
      ready = true;
      apply();
    } else if (id == IP_EVENT_ETH_LOST_IP) {
      ready = false;
      apply();
    }
  } else if (base == NUNUI_RELAY_EVENT) {
    configured = true;
    apply();
  } else if (base == WIFI_EVENT) {
    if (id == WIFI_EVENT_AP_START) {
      on_ap_start();
    } else if (id == WIFI_EVENT_AP_STACONNECTED) {
      tell(GATEWAY_EVENT_STATION_JOINED, ((wifi_event_ap_staconnected_t *)data)->mac);
    } else if (id == WIFI_EVENT_AP_STADISCONNECTED) {
      tell(GATEWAY_EVENT_STATION_LEFT, ((wifi_event_ap_stadisconnected_t *)data)->mac);
    }
  }
}

static esp_err_t
create_access_point_netif(void)
{
  static const esp_netif_ip_info_t address = {
    .ip = { .addr = AP_ADDRESS }, .gw = { .addr = AP_ADDRESS }, .netmask = { .addr = AP_NETMASK },
  };
  esp_netif_inherent_config_t config = ESP_NETIF_INHERENT_DEFAULT_WIFI_AP();
  config.ip_info = &address;
  ap = esp_netif_create_wifi(WIFI_IF_AP, &config);
  return ap ? esp_wifi_set_default_wifi_ap_handlers() : ESP_ERR_NO_MEM;
}

esp_err_t
relay_init(void)
{
  events = xQueueCreate(EVENTS_MAX, sizeof(gateway_event_t));
  config_lock = xSemaphoreCreateMutex();
  ESP_RETURN_ON_FALSE(events && config_lock, ESP_ERR_NO_MEM, TAG, "no memory");
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  snprintf(ssid, sizeof(ssid), "nunui-gw-%02x%02x", mac[4], mac[5]);

  ESP_RETURN_ON_ERROR(esp_netif_init(), TAG, "netif");
  ESP_RETURN_ON_ERROR(esp_event_loop_create_default(), TAG, "event loop");
  ESP_RETURN_ON_ERROR(create_access_point_netif(), TAG, "access point");
  ether = ether_create_netif();
  ESP_RETURN_ON_FALSE(ether, ESP_ERR_NO_MEM, TAG, "ethernet");
  // After the default handlers, so that on_ap_start finds the interface up.
  ESP_RETURN_ON_ERROR(esp_event_handler_register(NUNUI_ETHER_EVENT, ESP_EVENT_ANY_ID, on_event, NULL), TAG, "event");
  ESP_RETURN_ON_ERROR(esp_event_handler_register(NUNUI_RELAY_EVENT, ESP_EVENT_ANY_ID, on_event, NULL), TAG, "event");
  ESP_RETURN_ON_ERROR(esp_event_handler_register(IP_EVENT, ESP_EVENT_ANY_ID, on_event, NULL), TAG, "event");
  ESP_RETURN_ON_ERROR(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL), TAG, "event");
  esp_netif_action_start(ether, NULL, 0, NULL);
  return ESP_OK;
}

// The driver's own access point is open to all, and would be up for a moment
// between the two calls in apply. This one has a password that nobody knows.
static esp_err_t
close_access_point(void)
{
  wifi_config_t config = {
    .ap = {
      .ssid_len = strlen(ssid),
      .authmode = WIFI_AUTH_WPA2_PSK,
      .ssid_hidden = 1,
      .max_connection = 1,
      .beacon_interval = 100,
    },
  };
  memcpy(config.ap.ssid, ssid, config.ap.ssid_len);
  snprintf((char *)config.ap.password, sizeof(config.ap.password), "%08" PRIx32 "%08" PRIx32,
           esp_random(), esp_random());
  // Only a mode with an access point takes its configuration.
  ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_APSTA), TAG, "mode");
  return esp_wifi_set_config(WIFI_IF_AP, &config);
}

// Wi-Fi keeps its calibration in NVS, which R2P2 opens when Ruby's task starts.
static esp_err_t
start_wifi(void)
{
  static bool started = false;
  if (started) return ESP_OK;
  wifi_mode_t mode;
  if (esp_wifi_get_mode(&mode) == ESP_ERR_WIFI_NOT_INIT) {
    const wifi_init_config_t config = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&config), TAG, "esp_wifi_init");
    ESP_RETURN_ON_ERROR(esp_wifi_set_storage(WIFI_STORAGE_RAM), TAG, "storage");
  }
  ESP_RETURN_ON_ERROR(close_access_point(), TAG, "access point");
  // Never connects as a station. ESP-NOW uses it, also without the access point.
  ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "mode");
  ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "esp_wifi_start");
  ESP_RETURN_ON_ERROR(esp_wifi_set_ps(WIFI_PS_NONE), TAG, "power save");
  started = true;
  return ESP_OK;
}

bool
relay_is_up(void)
{
  wifi_mode_t mode;
  return esp_wifi_get_mode(&mode) == ESP_OK && mode == WIFI_MODE_APSTA;
}

int
Gateway_scan(gateway_access_point_t *found, int max)
{
  wifi_mode_t mode;
  if (start_wifi() != ESP_OK) return -1;
  // It would take the clients of a running access point off its channel.
  if (esp_wifi_get_mode(&mode) != ESP_OK || mode != WIFI_MODE_STA) return -1;
  if (esp_wifi_scan_start(NULL, true) != ESP_OK) return -1;
  int count = 0;
  wifi_ap_record_t record;
  while (count < max && esp_wifi_scan_get_ap_record(&record) == ESP_OK) {
    found[count].channel = record.primary;
    found[count].rssi = record.rssi;
    count++;
  }
  esp_wifi_clear_ap_list();
  return count;
}

int
Gateway_start_radio(int channel)
{
  if (channel < 1 || channel > 11) return -1;
  if (start_wifi() != ESP_OK) return -2;
  // Without the access point, this is the channel. With it, that one's.
  esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
  if (ESPNow_start() != 0) return -2;
  ESPNow_without_connection();
  return 0;
}

int
Gateway_start(const char *key_hex, size_t length, int channel)
{
  uint8_t key[NUNUI_GATEWAY_KEY_LEN];
  char password[NUNUI_GATEWAY_PASSWORD_LEN + 1];
  if (channel < 1 || channel > 11) return -1;
  if (!nunui_gateway_key_parse(key_hex, length, key)) return -1;
  if (!nunui_gateway_password(key, ssid, password)) return -1;
  if (Gateway_start_radio(channel) != 0) return -2;
  nunui_gateway_espnow_key(key, espnow_key);

  wifi_config_t config = {
    .ap = {
      .ssid_len = strlen(ssid),
      .channel = channel,
      .authmode = WIFI_AUTH_WPA2_PSK,
      .max_connection = AP_CLIENTS_MAX,
      .beacon_interval = 100,
    },
  };
  memcpy(config.ap.ssid, ssid, config.ap.ssid_len);
  memcpy(config.ap.password, password, NUNUI_GATEWAY_PASSWORD_LEN);
  xSemaphoreTake(config_lock, portMAX_DELAY);
  ap_config = config;
  xSemaphoreGive(config_lock);
  if (hello_start(key, ssid, channel) != ESP_OK) return -2;
  if (esp_event_post(NUNUI_RELAY_EVENT, NUNUI_RELAY_CONFIGURE, NULL, 0, pdMS_TO_TICKS(1000)) != ESP_OK) return -2;
  return 0;
}

bool
Gateway_next_event(gateway_event_t *event)
{
  return xQueueReceive(events, event, 0) == pdTRUE;
}

void
Gateway_get_relay(gateway_relay_t *relay)
{
  memset(relay, 0, sizeof(*relay));
  strlcpy(relay->ssid, ssid, sizeof(relay->ssid));
  xSemaphoreTake(config_lock, portMAX_DELAY);
  memcpy(relay->password, ap_config.ap.password, NUNUI_GATEWAY_PASSWORD_LEN);
  if (relay->password[0]) memcpy(relay->espnow_key, espnow_key, sizeof(espnow_key));
  xSemaphoreGive(config_lock);
  relay->channel = ESPNow_channel();
  relay->failed = ap_failed;
  relay->ready = relay_is_up();
  wifi_sta_list_t stations;
  if (relay->ready && esp_wifi_ap_get_sta_list(&stations) == ESP_OK) {
    for (int i = 0; i < stations.num && i < GATEWAY_STATIONS_MAX; i++) {
      memcpy(relay->stations[relay->station_count++], stations.sta[i].mac, 6);
    }
  }
  ether_counts_t counts;
  ether_get_counts(&counts);
  relay->frames_received = counts.received;
  relay->frames_sent = counts.sent;
  relay->frames_dropped = counts.receive_dropped + counts.send_dropped;
  relay->out_of_step = counts.out_of_step;
}
