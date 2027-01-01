# ESP32 ports of the gems in firmware/mrbgems. libmruby (built by PicoRuby's rake)
# calls into these, so link them as a whole archive.
idf_component_register(
  SRCS "pdm_mic.c" "mic_filter.c" "mic_decimator.c" "tone_core.c" "tone_listener.c" "pad.c" "equip.c" "wifi_power.c" "wake_word.cc" "wake_audio.c" "ds_key.c"
  INCLUDE_DIRS
    "../../mrbgems/picoruby-pdm-mic/include"
    "../../mrbgems/picoruby-nunui-pad/include"
    "../../mrbgems/picoruby-nunui-equip/include"
    "../../mrbgems/picoruby-nunui-wifi-power/include"
    "../../mrbgems/picoruby-nunui-wake-word/include"
    "../../mrbgems/picoruby-nunui-ds-key/include"
  PRIV_REQUIRES esp_driver_i2s esp_ringbuf esp_driver_gpio esp_driver_rmt esp_driver_touch_sens esp_adc esp_timer esp_wifi esp_event esp_netif mbedtls esp_hw_support
                microfrontend
  WHOLE_ARCHIVE
)
# TFLite Micro is built without exceptions and RTTI, and so is wake_word.cc.
set_source_files_properties(wake_word.cc PROPERTIES COMPILE_OPTIONS "-fno-exceptions;-fno-rtti;-std=gnu++17")
# The pitch and frequency estimators run every 16ms on core 1, beside the
# wake word: built for speed, whatever CONFIG_COMPILER_OPTIMIZATION says. So
# are the filters on the microphone's samples.
set_source_files_properties(tone_core.c mic_filter.c mic_decimator.c PROPERTIES COMPILE_OPTIONS "-O2")
