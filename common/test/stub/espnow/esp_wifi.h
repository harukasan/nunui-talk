#pragma once
#include <stdint.h>
#include "esp_err.h"

typedef enum { WIFI_IF_STA = 0 } wifi_interface_t;
typedef enum { WIFI_SECOND_CHAN_NONE = 0 } wifi_second_chan_t;
typedef struct { uint8_t ssid[33]; uint8_t primary; } wifi_ap_record_t;

esp_err_t esp_wifi_start(void);
esp_err_t esp_wifi_disconnect(void);
esp_err_t esp_wifi_set_channel(uint8_t primary, wifi_second_chan_t second);
esp_err_t esp_wifi_get_mac(wifi_interface_t ifx, uint8_t *mac);
esp_err_t esp_wifi_get_channel(uint8_t *primary, wifi_second_chan_t *second);
esp_err_t esp_wifi_sta_get_ap_info(wifi_ap_record_t *ap);
