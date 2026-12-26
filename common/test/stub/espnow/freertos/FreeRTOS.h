#pragma once
#define pdTRUE 1
#define pdFALSE 0
// The tests call the callbacks of the Wi-Fi task themselves, on one thread.
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portENTER_CRITICAL(lock) ((*(lock))++)
#define portEXIT_CRITICAL(lock) ((*(lock))--)
#define pdMS_TO_TICKS(ms) (ms)
