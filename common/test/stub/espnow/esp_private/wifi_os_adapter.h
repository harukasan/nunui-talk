// Stand-in for ESP-IDF's header: what send_lock.c uses of it.
#pragma once
#include <stdint.h>

typedef struct {
  int32_t (*_mutex_lock)(void *mutex);
  int32_t (*_mutex_unlock)(void *mutex);
} wifi_osi_funcs_t;

extern wifi_osi_funcs_t g_wifi_osi_funcs;
