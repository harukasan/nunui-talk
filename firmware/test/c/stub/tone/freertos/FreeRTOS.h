// What tone_listener.c needs of FreeRTOS, answered by tone_listener_test.c.
#pragma once
#include <stddef.h>
#include <stdint.h>
#define pdPASS 1
#define pdMS_TO_TICKS(ms) (ms)
// The tests are on one thread.
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portENTER_CRITICAL(lock) ((*(lock))++)
#define portEXIT_CRITICAL(lock) ((*(lock))--)
