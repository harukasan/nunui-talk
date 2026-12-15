# ESP32 ports of the gems in firmware/mrbgems. libmruby (built by PicoRuby's rake)
# calls into these, so link them as a whole archive.
idf_component_register(
  SRCS "pdm_mic.c" "pad.c" "equip.c" "wifi_power.c" "espnow.c"
  INCLUDE_DIRS
    "../../mrbgems/picoruby-pdm-mic/include"
    "../../mrbgems/picoruby-nunui-pad/include"
    "../../mrbgems/picoruby-nunui-equip/include"
    "../../mrbgems/picoruby-nunui-wifi-power/include"
    "../../mrbgems/picoruby-nunui-espnow/include"
  PRIV_REQUIRES esp_driver_i2s esp_ringbuf esp_driver_gpio esp_driver_rmt esp_driver_touch_sens esp_adc esp_timer esp_wifi esp_event esp_netif mbedtls
  WHOLE_ARCHIVE
)
