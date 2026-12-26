# ESP32 port of mrbgems/picoruby-nunui-gateway. libmruby (built by PicoRuby's
# rake) calls into it, so link it as a whole archive.
idf_component_register(
  SRCS "usb.c" "ether.c" "relay.c" "hello.c" "status.c"
  INCLUDE_DIRS "../../mrbgems/picoruby-nunui-gateway/include"
  PRIV_REQUIRES esp_tinyusb esp_app_format esp_hw_support esp_event esp_netif esp_timer esp_wifi hal lwip soc
                nunui-espnow
  WHOLE_ARCHIVE
)
