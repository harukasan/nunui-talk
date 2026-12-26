// The little of ESP-IDF, FreeRTOS and TinyUSB that ether.c uses, for the host.
// ether_test.c has the functions. The other headers here only include this one.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL (-1)
#define ESP_LOGE(tag, ...) ((void)(tag))

typedef const char *esp_event_base_t;
#define ESP_EVENT_DECLARE_BASE(name) extern const esp_event_base_t name
#define ESP_EVENT_DEFINE_BASE(name) const esp_event_base_t name = #name
esp_err_t esp_event_post(esp_event_base_t base, int32_t id, const void *data, size_t size, uint32_t ticks);

#define MALLOC_CAP_INTERNAL 1
size_t heap_caps_get_free_size(uint32_t caps);

#define ESP_MAC_ETH 0
esp_err_t esp_read_mac(uint8_t *mac, int type);

typedef struct esp_netif_obj esp_netif_t;
typedef struct {
  int flags, get_ip_event, lost_ip_event, route_prio;
  const char *if_key, *if_desc;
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
#define IP_EVENT_ETH_GOT_IP 1
#define IP_EVENT_ETH_LOST_IP 2
int ethernetif_init(void);
int ethernetif_input(void);
esp_netif_t *esp_netif_new(const esp_netif_config_t *config);
esp_err_t esp_netif_set_mac(esp_netif_t *netif, uint8_t *mac);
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
int xTaskCreatePinnedToCore(TaskFunction_t task, const char *name, uint32_t stack, void *arg, int priority, void *handle, int core);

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
