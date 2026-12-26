// Host-side test of send_lock.c, with stand-ins for the Wi-Fi library's lock and
// for the function that sends. Built and run by `rake test:c` in firmware/.
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "esp_private/wifi_os_adapter.h"

int __wrap_ieee80211_send_action_vendor_spec(uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t f);

static int checks = 0;
static int failures = 0;

#define CHECK(condition) do { \
  checks++; \
  if (!(condition)) { failures++; printf("%s:%d: %s\n", __FILE__, __LINE__, #condition); } \
} while (0)

static int the_lock;
void *g_wifi_global_lock = &the_lock;

static int held = 0;
static int calls = 0;
static int held_in_call = 0;
static uint32_t arguments[6];
static int answer = 0;

static int32_t
lock(void *mutex)
{
  CHECK(mutex == &the_lock);
  held++;
  return 1;
}

static int32_t
unlock(void *mutex)
{
  CHECK(mutex == &the_lock);
  held--;
  return 1;
}

wifi_osi_funcs_t g_wifi_osi_funcs = { ._mutex_lock = lock, ._mutex_unlock = unlock };

int
__real_ieee80211_send_action_vendor_spec(uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t e, uint32_t f)
{
  const uint32_t got[6] = { a, b, c, d, e, f };
  memcpy(arguments, got, sizeof(got));
  calls++;
  held_in_call = held;
  return answer;
}

static void
sends_with(int result)
{
  calls = held_in_call = 0;
  answer = result;
  CHECK(__wrap_ieee80211_send_action_vendor_spec(1, 2, 3, 4, 5, 0xfffffff6) == result);
  CHECK(calls == 1);
  CHECK(held_in_call == 1);
  CHECK(held == 0);
  const uint32_t expected[6] = { 1, 2, 3, 4, 5, 0xfffffff6 };
  CHECK(memcmp(arguments, expected, sizeof(expected)) == 0);
}

int
main(void)
{
  sends_with(0);
  // An error of the library gives the lock back too.
  sends_with(0x3067);
  printf("send_lock: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
