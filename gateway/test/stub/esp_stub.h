// The little of ESP-IDF, FreeRTOS and TinyUSB that ether.c and relay.c use, for
// the host. ether_test.c and relay_test.c have the functions, each those that it
// needs. The other headers here only include this one.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL (-1)
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_WIFI_NOT_INIT 0x3001
const char *esp_err_to_name(esp_err_t err);
#define ESP_LOGE(tag, ...) ((void)(tag))
#define ESP_RETURN_ON_ERROR(call, tag, ...) do { \
  esp_err_t err_ = (call); \
  if (err_ != ESP_OK) { ESP_LOGE(tag, __VA_ARGS__); return err_; } \
} while (0)
#define ESP_RETURN_ON_FALSE(condition, err, tag, ...) do { \
  if (!(condition)) { ESP_LOGE(tag, __VA_ARGS__); return err; } \
} while (0)
uint32_t esp_random(void);

typedef const char *esp_event_base_t;
#define ESP_EVENT_DECLARE_BASE(name) extern const esp_event_base_t name
#define ESP_EVENT_DEFINE_BASE(name) const esp_event_base_t name = #name
#define ESP_EVENT_ANY_ID (-1)
typedef void (*esp_event_handler_t)(void *arg, esp_event_base_t base, int32_t id, void *data);
esp_err_t esp_event_loop_create_default(void);
esp_err_t esp_event_handler_register(esp_event_base_t base, int32_t id, esp_event_handler_t handler, void *arg);
esp_err_t esp_event_post(esp_event_base_t base, int32_t id, const void *data, size_t size, uint32_t ticks);

#define MALLOC_CAP_INTERNAL 1
size_t heap_caps_get_free_size(uint32_t caps);

#define ESP_MAC_ETH 0
#define ESP_MAC_WIFI_STA 1
esp_err_t esp_read_mac(uint8_t *mac, int type);

typedef struct esp_netif_obj esp_netif_t;
#define ESP_IP4TOADDR(a, b, c, d) ((uint32_t)(a) | (uint32_t)(b) << 8 | (uint32_t)(c) << 16 | (uint32_t)(d) << 24)
typedef struct { uint32_t addr; } esp_ip4_addr_t;
typedef struct { esp_ip4_addr_t ip, netmask, gw; } esp_netif_ip_info_t;
typedef struct { esp_ip4_addr_t ip; } esp_netif_dns_info_t;
typedef struct {
  int flags, get_ip_event, lost_ip_event, route_prio;
  const char *if_key, *if_desc;
  const esp_netif_ip_info_t *ip_info;
} esp_netif_inherent_config_t;
typedef struct {
  void *handle;
  esp_err_t (*transmit)(void *handle, void *buffer, size_t size);
  esp_err_t (*transmit_wrap)(void *handle, void *buffer, size_t size, void *pbuf);
  void (*driver_free_rx_buffer)(void *handle, void *buffer);
} esp_netif_driver_ifconfig_t;
struct esp_netif_netstack_config {
  struct {
    int (*init_fn)(void);
    int (*input_fn)(void);
  } lwip;
};
typedef struct {
  const esp_netif_inherent_config_t *base;
  const esp_netif_driver_ifconfig_t *driver;
  const struct esp_netif_netstack_config *stack;
} esp_netif_config_t;
#define ESP_NETIF_DHCP_CLIENT 1
#define ESP_NETIF_FLAG_EVENT_IP_MODIFIED 2
extern const esp_event_base_t IP_EVENT;
#define IP_EVENT_ETH_GOT_IP 1
#define IP_EVENT_ETH_LOST_IP 2
int ethernetif_init(void);
int ethernetif_input(void);
esp_netif_t *esp_netif_new(const esp_netif_config_t *config);
esp_err_t esp_netif_set_mac(esp_netif_t *netif, uint8_t *mac);
esp_err_t esp_netif_init(void);
void esp_netif_action_start(void *netif, esp_event_base_t base, int32_t id, void *data);
void esp_netif_action_connected(void *netif, esp_event_base_t base, int32_t id, void *data);
void esp_netif_action_disconnected(void *netif, esp_event_base_t base, int32_t id, void *data);
#define ESP_NETIF_DNS_MAIN 0
#define ESP_NETIF_OP_SET 1
#define ESP_NETIF_DOMAIN_NAME_SERVER 6
esp_err_t esp_netif_get_dns_info(esp_netif_t *netif, int type, esp_netif_dns_info_t *dns);
esp_err_t esp_netif_set_dns_info(esp_netif_t *netif, int type, esp_netif_dns_info_t *dns);
esp_err_t esp_netif_dhcps_option(esp_netif_t *netif, int mode, int id, void *value, uint32_t size);
esp_err_t esp_netif_dhcps_stop(esp_netif_t *netif);
esp_err_t esp_netif_dhcps_start(esp_netif_t *netif);
esp_err_t esp_netif_napt_enable(esp_netif_t *netif);
esp_err_t esp_netif_receive(esp_netif_t *netif, void *buffer, size_t size, void *handle);

#define pdTRUE 1
#define pdFALSE 0
#define pdPASS 1
#define portMAX_DELAY UINT32_MAX
#define pdMS_TO_TICKS(ms) ((uint32_t)(ms))
typedef void *QueueHandle_t;
typedef void *SemaphoreHandle_t;
typedef void (*TaskFunction_t)(void *arg);
QueueHandle_t xQueueCreate(size_t length, size_t item_size);
int xQueueSend(QueueHandle_t queue, const void *item, uint32_t ticks);
int xQueueReceive(QueueHandle_t queue, void *item, uint32_t ticks);
SemaphoreHandle_t xSemaphoreCreateBinary(void);
int xSemaphoreTake(SemaphoreHandle_t semaphore, uint32_t ticks);
int xSemaphoreGive(SemaphoreHandle_t semaphore);
SemaphoreHandle_t xSemaphoreCreateMutex(void);
int xTaskCreatePinnedToCore(TaskFunction_t task, const char *name, uint32_t stack, void *arg, int priority, void *handle, int core);

typedef enum { WIFI_MODE_NULL, WIFI_MODE_STA, WIFI_MODE_AP, WIFI_MODE_APSTA } wifi_mode_t;
typedef enum { WIFI_AUTH_OPEN, WIFI_AUTH_WPA2_PSK = 3 } wifi_auth_mode_t;
#define WIFI_IF_AP 1
#define WIFI_STORAGE_RAM 1
#define WIFI_PS_NONE 0
#define WIFI_SECOND_CHAN_NONE 0
typedef union {
  struct {
    uint8_t ssid[32], password[64];
    uint8_t ssid_len, channel, authmode, ssid_hidden, max_connection;
    uint16_t beacon_interval;
  } ap;
} wifi_config_t;
typedef struct { int nothing; } wifi_init_config_t;
#define WIFI_INIT_CONFIG_DEFAULT() { 0 }
#define ESP_NETIF_INHERENT_DEFAULT_WIFI_AP() { 0 }
typedef struct { uint8_t primary; int8_t rssi; } wifi_ap_record_t;
typedef struct { struct { uint8_t mac[6]; } sta[10]; int num; } wifi_sta_list_t;
extern const esp_event_base_t WIFI_EVENT;
#define WIFI_EVENT_AP_START 12
#define WIFI_EVENT_AP_STACONNECTED 14
#define WIFI_EVENT_AP_STADISCONNECTED 15
typedef struct { uint8_t mac[6]; } wifi_event_ap_staconnected_t;
typedef struct { uint8_t mac[6]; } wifi_event_ap_stadisconnected_t;
esp_netif_t *esp_netif_create_wifi(int interface, const esp_netif_inherent_config_t *config);
esp_err_t esp_wifi_set_default_wifi_ap_handlers(void);
esp_err_t esp_wifi_init(const wifi_init_config_t *config);
esp_err_t esp_wifi_set_storage(int storage);
esp_err_t esp_wifi_get_mode(wifi_mode_t *mode);
esp_err_t esp_wifi_set_mode(wifi_mode_t mode);
esp_err_t esp_wifi_set_config(int interface, wifi_config_t *config);
esp_err_t esp_wifi_set_channel(uint8_t channel, int second);
esp_err_t esp_wifi_set_ps(int type);
esp_err_t esp_wifi_start(void);
esp_err_t esp_wifi_scan_start(const void *config, bool wait);
esp_err_t esp_wifi_scan_get_ap_record(wifi_ap_record_t *record);
esp_err_t esp_wifi_clear_ap_list(void);
esp_err_t esp_wifi_ap_get_sta_list(wifi_sta_list_t *stations);

typedef struct cdcacm_event cdcacm_event_t;
#define TINYUSB_CDC_ACM_1 1
uint32_t tud_cdc_n_available(uint8_t port);
uint32_t tud_cdc_n_read(uint8_t port, void *buffer, uint32_t size);
void tud_cdc_n_read_flush(uint8_t port);
uint32_t tud_cdc_n_write_available(uint8_t port);
uint32_t tud_cdc_n_write(uint8_t port, const void *buffer, uint32_t size);
uint32_t tud_cdc_n_write_flush(uint8_t port);
bool tud_cdc_n_write_clear(uint8_t port);
void tud_cdc_tx_complete_cb(uint8_t port);
