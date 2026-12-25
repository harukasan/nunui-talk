# ESP-IDF project for the nunui firmware.
# PicoRuby comes from the R2P2-ESP32 submodule in vendor/, and what other firmware
# could use too from common/. Everything else we customize lives here.
cmake_minimum_required(VERSION 3.16)

set(EXTRA_COMPONENT_DIRS
  ${CMAKE_CURRENT_LIST_DIR}/../vendor/R2P2-ESP32/components
  ${CMAKE_CURRENT_LIST_DIR}/../common/components
)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(nunui)
