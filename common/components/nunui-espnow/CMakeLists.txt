# ESP32 port of common/mrbgems/picoruby-nunui-espnow. libmruby (built by
# PicoRuby's rake) calls into it, so link it as a whole archive.
idf_component_register(
  SRCS "espnow.c" "espnow_core.c" "gateway_core.c"
  INCLUDE_DIRS "../../mrbgems/picoruby-nunui-espnow/include"
  PRIV_REQUIRES esp_wifi esp_timer mbedtls
  WHOLE_ARCHIVE
)
