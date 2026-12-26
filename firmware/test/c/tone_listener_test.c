// Host tests of components/nunui/tone_listener.c (rake test:c): the rates it
// asks the microphone for. The microphone and FreeRTOS are stand-ins, and the
// work task never runs.
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/task.h"
#include "pdm_mic.h"
#include "tone_listener.h"

static int checks, failures;

#define CHECK(cond, ...) do { \
  checks++; \
  if (!(cond)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } \
} while (0)

// ---- the microphone ----

static uint32_t mic_rate = PDM_MIC_BASE_RATE;
static uint32_t capture_rate = PDM_MIC_BASE_RATE;
static bool stuck; // the rate does not change
static bool waited;
static int asked;

uint32_t
PDMMic_rate(void)
{
  return mic_rate;
}

float
PDMMic_gain(void)
{
  return 4.0f;
}

bool
PDMMic_capture_at(uint32_t rate, bool wait)
{
  asked++;
  waited = wait;
  if (!stuck) capture_rate = rate;
  return capture_rate == rate;
}

// ---- FreeRTOS ----

static size_t sent;

StreamBufferHandle_t
xStreamBufferCreateWithCaps(size_t size, size_t trigger, int caps)
{
  static int stream;
  (void)size, (void)trigger, (void)caps;
  return (StreamBufferHandle_t)&stream;
}

size_t
xStreamBufferSend(StreamBufferHandle_t stream, const void *data, size_t bytes, int wait)
{
  (void)stream, (void)data, (void)wait;
  sent += bytes;
  return bytes;
}

size_t
xStreamBufferReceive(StreamBufferHandle_t stream, void *data, size_t bytes, int wait)
{
  (void)stream, (void)data, (void)bytes, (void)wait;
  return 0;
}

int
xStreamBufferReset(StreamBufferHandle_t stream)
{
  (void)stream;
  return pdPASS;
}

int
xTaskCreatePinnedToCore(void (*run)(void *), const char *name, int stack, void *arg, int priority, TaskHandle_t *task, int core)
{
  static int handle;
  (void)run, (void)name, (void)stack, (void)arg, (void)priority, (void)core;
  *task = (TaskHandle_t)&handle;
  return pdPASS;
}

void
vTaskDelay(int ticks)
{
  (void)ticks;
}

int64_t
esp_timer_get_time(void)
{
  return 0;
}

// ---- tests ----

static bool
listens(void)
{
  int16_t samples[4] = { 0 };
  sent = 0;
  ToneListener_feed(samples, 4);
  return sent > 0;
}

static int
watch(int freq)
{
  int size = 1;
  return ToneListener_watch(&freq, &size, 1, 40);
}

static void
start_over(void)
{
  stuck = false;
  mic_rate = PDM_MIC_BASE_RATE;
  ToneListener_stop();
  asked = 0;
}

static void
test_only_high_frequencies_take_the_higher_rate(void)
{
  start_over();
  CHECK(watch(7000) == 0 && listens(), "7000Hz was not watched");
  CHECK(capture_rate == PDM_MIC_BASE_RATE, "7000Hz is read at %uHz", (unsigned)capture_rate);
  CHECK(watch(7001) == 0 && listens(), "7001Hz was not watched");
  CHECK(capture_rate == PDM_MIC_HIGH_RATE && waited, "7001Hz is read at %uHz", (unsigned)capture_rate);
  int freqs[] = { 697, 1209, 19000 };
  int sizes[] = { 1, 2 };
  start_over();
  CHECK(ToneListener_watch(freqs, sizes, 2, 40) == 0 && capture_rate == PDM_MIC_HIGH_RATE,
        "a high one in the last group is read at %uHz", (unsigned)capture_rate);
}

static void
test_the_rate_goes_back(void)
{
  start_over();
  watch(19000);
  ToneListener_stop();
  CHECK(capture_rate == PDM_MIC_BASE_RATE && !listens(), "after stop: %uHz", (unsigned)capture_rate);
  CHECK(!waited, "stop waits for the microphone");
  watch(19000);
  CHECK(watch(1000) == 0 && capture_rate == PDM_MIC_BASE_RATE, "for a low one: %uHz", (unsigned)capture_rate);
  watch(19000);
  CHECK(ToneListener_pitch(48, 84, 60, 40) == 0 && capture_rate == PDM_MIC_BASE_RATE, "for notes: %uHz", (unsigned)capture_rate);
  CHECK(listens(), "the notes are not heard");
}

static void
test_nothing_is_watched_when_the_rate_does_not_change(void)
{
  start_over();
  stuck = true;
  int err = watch(19000);
  CHECK(err == TONE_LISTENER_NO_RATE, "it returned %d", err);
  CHECK(!listens(), "it listens at the wrong rate");
  stuck = false;
  CHECK(watch(19000) == 0 && listens(), "it does not start later");
}

static void
test_bad_arguments_leave_the_microphone_alone(void)
{
  start_over();
  int freqs[16];
  for (int i = 0; i < 16; i++) freqs[i] = 1000 + i * 200;
  int past[] = { 17, -1 };
  int none[] = { 1, 0 };
  int five[] = { 1, 1, 1, 1, 1 };
  CHECK(ToneListener_watch(freqs, past, 2, 40) == TONE_LISTENER_BAD_ARGUMENTS, "groups of 17 and -1 were taken");
  CHECK(ToneListener_watch(freqs, none, 2, 40) == TONE_LISTENER_BAD_ARGUMENTS, "an empty group was taken");
  CHECK(ToneListener_watch(freqs, five, 5, 40) == TONE_LISTENER_BAD_ARGUMENTS, "five groups were taken");
  CHECK(ToneListener_watch(freqs, five, 0, 40) == TONE_LISTENER_BAD_ARGUMENTS, "no group was taken");
  CHECK(watch(23900) == TONE_LISTENER_BAD_ARGUMENTS, "23900Hz was taken");
  CHECK(asked == 0 && !listens(), "the microphone was asked %d times", asked);
  mic_rate = 0;
  CHECK(watch(19000) == TONE_LISTENER_NO_MICROPHONE, "it listens without a microphone");
}

int
main(void)
{
  test_only_high_frequencies_take_the_higher_rate();
  test_the_rate_goes_back();
  test_nothing_is_watched_when_the_rate_does_not_change();
  test_bad_arguments_leave_the_microphone_alone();
  printf("tone_listener: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
