#include "esp_wifi.h"

#include "nunui_wifi_power.h"

int
WiFiPower_set_save(bool save)
{
  return esp_wifi_set_ps(save ? WIFI_PS_MIN_MODEM : WIFI_PS_NONE) == ESP_OK ? 0 : -1;
}
