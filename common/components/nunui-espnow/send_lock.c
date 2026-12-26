// Works around a race in ESP-IDF's Wi-Fi library, which comes without source
// (seen in v5.5.5, https://github.com/espressif/esp-idf/issues/19269).
//
// All that Wi-Fi sends waits in one linked list. The rest of the library adds to
// it with the library's lock held, but ESP-NOW does not take it. When both add
// at the same time, frames fall out of the list and their buffers never come
// back. Once all are gone, neither Wi-Fi nor ESP-NOW sends until a restart.
//
// This is the function that ESP-NOW sends through, and CMakeLists.txt has the
// linker put ours before it. The lock is recursive, as the function takes it for
// the buffer too.
#include <stdbool.h>
#include <stdint.h>

#include "esp_private/wifi_os_adapter.h"

extern void *g_wifi_global_lock;
volatile bool diag_lock = true;

int __real_ieee80211_send_action_vendor_spec(uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t f);

int
__wrap_ieee80211_send_action_vendor_spec(uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t f)
{
  bool lock = diag_lock;
  if (lock) g_wifi_osi_funcs._mutex_lock(g_wifi_global_lock);
  int result = __real_ieee80211_send_action_vendor_spec(a, b, c, d, e, f);
  if (lock) g_wifi_osi_funcs._mutex_unlock(g_wifi_global_lock);
  return result;
}
