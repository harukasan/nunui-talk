# ESP32 ports of the gems in firmware/mrbgems. libmruby (built by PicoRuby's rake)
# calls into these, so link them as a whole archive.
idf_component_register(
  SRCS "pdm_mic.c"
  INCLUDE_DIRS "../../mrbgems/picoruby-pdm-mic/include"
  PRIV_REQUIRES esp_driver_i2s esp_ringbuf
  WHOLE_ARCHIVE
)
