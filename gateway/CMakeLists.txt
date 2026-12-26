# ESP-IDF project for the AtomS3U of the gateway. PicoRuby comes from the
# R2P2-ESP32 submodule in vendor/, and what the nui's firmware uses too from common/.
cmake_minimum_required(VERSION 3.16)

set(EXTRA_COMPONENT_DIRS
  ${CMAKE_CURRENT_LIST_DIR}/../vendor/R2P2-ESP32/components
  ${CMAKE_CURRENT_LIST_DIR}/../common/components
)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# A message of the console can be a line of over 2000 bytes: more than fits the
# default of 1024 in picoruby-machine, which drops what does not fit.
idf_build_set_property(COMPILE_DEFINITIONS "-DPICORB_STDIN_BUFFER_SIZE=4096" APPEND)
# Connections that go through at the same time. lwIP's 512 takes 14KB.
idf_build_set_property(COMPILE_DEFINITIONS "-DIP_NAPT_MAX=128" APPEND)
# ESP-NOW messages that wait while the app does not read them, as in the shell.
# Without PSRAM, they take the memory that Wi-Fi needs.
idf_build_set_property(COMPILE_DEFINITIONS "-DNUNUI_ESPNOW_QUEUE_LENGTH=8;-DNUNUI_ESPNOW_OWN_INBOX_LENGTH=2;-DNUNUI_ESPNOW_CODE_INBOX_LENGTH=8" APPEND)
project(nunui-gateway)
