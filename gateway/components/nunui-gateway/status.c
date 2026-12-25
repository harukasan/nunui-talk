#include <string.h>

#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_mac.h"
#include "esp_system.h"

#include "nunui_gateway.h"

static const char *
reset_reason(void)
{
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:   return "power on";
    case ESP_RST_EXT:       return "reset pin";
    case ESP_RST_SW:        return "restart";
    case ESP_RST_PANIC:     return "panic";
    case ESP_RST_INT_WDT:   return "interrupt watchdog";
    case ESP_RST_TASK_WDT:  return "task watchdog";
    case ESP_RST_WDT:       return "watchdog";
    case ESP_RST_BROWNOUT:  return "brownout";
    case ESP_RST_USB:       return "usb";
    default:                return "other";
  }
}

void
Gateway_get_status(gateway_status_t *status)
{
  status->version = esp_app_get_description()->version;
  esp_read_mac(status->mac, ESP_MAC_WIFI_STA);
  status->reset_reason = reset_reason();
  status->free_heap = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
  status->min_free_heap = heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
  status->largest_block = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
}
