// ToneListener on the ESP32 (see tone_listener.h).
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/stream_buffer.h"
#include "freertos/task.h"

#include "pdm_mic.h"
#include "tone_core.h"
#include "tone_listener.h"

static const char *TAG = "tone";

#define MODE_OFF 0
#define MODE_WATCH 1
#define MODE_PITCH 2

// The longest window: 64ms at 48kHz.
#define WINDOW_MAX 3072
// 250ms of samples at 48kHz between the reader and the work, in PSRAM.
#define STREAM_BYTES 24000
#define TASK_STACK 4096
// On core 1 with the microphone's reader (5), below it, so that the reader
// always comes first. Ruby runs on core 0.
#define TASK_PRIORITY 2
#define IDLE_WAIT_MS 300

static StreamBufferHandle_t stream;
static TaskHandle_t task;
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static volatile int mode;
static volatile bool idle = true;
static volatile uint32_t lost_bytes;
// The longest that one window took, in µs.
static volatile uint32_t longest_us;

// The work task's own while a mode is on. Set only while it is idle.
static ToneGoertzel goertzel;
static TonePitch pitch;
static float diff[TONE_PITCH_DIFF_MAX];
static int16_t window[WINDOW_MAX];
static size_t fill_bytes;

// Shared with the Ruby side, under mux.
static ToneEvents events;
static int levels[TONE_MAX_FREQS];
static int level_count;

static void
work(void *arg)
{
  (void)arg;
  for (;;) {
    // Busy before it reads the mode, so that prepare, which turns the mode
    // off and then waits for idle, never sees it idle while it works on the
    // old mode.
    idle = false;
    __sync_synchronize();
    int m = mode;
    if (m == MODE_OFF) {
      idle = true;
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    int win = m == MODE_WATCH ? goertzel.window : TONE_PITCH_WINDOW;
    int hop = m == MODE_WATCH ? goertzel.window : TONE_PITCH_HOP;
    size_t want = (size_t)win * sizeof(int16_t);
    fill_bytes += xStreamBufferReceive(stream, (uint8_t *)window + fill_bytes, want - fill_bytes, pdMS_TO_TICKS(50));
    if (fill_bytes < want) continue;

    int64_t began = esp_timer_get_time();
    int32_t value;
    bool onset = false;
    int local[TONE_MAX_FREQS];
    int count;
    if (m == MODE_WATCH) {
      value = ToneGoertzel_judge(&goertzel, window);
      count = ToneGoertzel_levels(&goertzel, local);
    } else {
      value = TonePitch_judge(&pitch, window, &onset);
      local[0] = (int)(pitch.last_hz * 10.0f);
      local[1] = pitch.last_confidence;
      local[2] = (int)pitch.last_rms;
      count = 3;
    }
    uint32_t took = (uint32_t)(esp_timer_get_time() - began);
    if (took > longest_us) longest_us = took;
    if (mode == m) {
      portENTER_CRITICAL(&mux);
      ToneEvents_add(&events, value, (uint32_t)hop, onset);
      memcpy(levels, local, sizeof(int) * (size_t)count);
      level_count = count;
      portEXIT_CRITICAL(&mux);
    }
    memmove(window, window + hop, (size_t)(win - hop) * sizeof(int16_t));
    fill_bytes = (size_t)(win - hop) * sizeof(int16_t);
  }
}

// Stops what it listened for, and waits until the work task is idle, so that
// its state can be set. Makes the stream and the task the first time.
static int
prepare(void)
{
  mode = MODE_OFF;
  __sync_synchronize();
  if (!stream) {
    stream = xStreamBufferCreateWithCaps(STREAM_BYTES, sizeof(int16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!stream) return TONE_LISTENER_NO_MEMORY;
  }
  if (!task) {
    if (xTaskCreatePinnedToCore(work, "tone", TASK_STACK, NULL, TASK_PRIORITY, &task, 1) != pdPASS) {
      task = NULL;
      return TONE_LISTENER_NO_MEMORY;
    }
  }
  for (int waited = 0; !idle && waited < IDLE_WAIT_MS; waited += 10) {
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  if (!idle) return TONE_LISTENER_NO_MEMORY;
  xStreamBufferReset(stream);
  fill_bytes = 0;
  lost_bytes = 0;
  longest_us = 0;
  return 0;
}

static void
reset_events(uint32_t rate, int min_ms)
{
  portENTER_CRITICAL(&mux);
  ToneEvents_init(&events, (int)rate, (uint32_t)min_ms);
  level_count = 0;
  portEXIT_CRITICAL(&mux);
}

int
ToneListener_watch(const int *freqs, const int *group_sizes, int groups, int min_ms)
{
  uint32_t rate = PDMMic_rate();
  if (rate == 0) return TONE_LISTENER_NO_MICROPHONE;
  if (groups < 1 || groups > TONE_MAX_GROUPS) return TONE_LISTENER_BAD_ARGUMENTS;
  int count = 0;
  for (int i = 0; i < groups; i++) {
    if (group_sizes[i] < 1 || group_sizes[i] > TONE_MAX_FREQS - count) return TONE_LISTENER_BAD_ARGUMENTS;
    count += group_sizes[i];
  }
  bool high = false;
  for (int i = 0; i < count; i++) {
    if (freqs[i] > TONE_HIGH_HZ) high = true;
  }
  if (high && rate == PDM_MIC_BASE_RATE) rate = PDM_MIC_HIGH_RATE;
  ToneGoertzel g;
  if (min_ms < 0 || ToneGoertzel_init(&g, (int)rate, freqs, group_sizes, groups) < 0 || g.window > WINDOW_MAX) {
    return TONE_LISTENER_BAD_ARGUMENTS;
  }
  // The samples at the higher rate come without the gain.
  if (rate != PDMMic_rate()) {
    for (int i = 0; i < g.count; i++) g.min_power[i] /= PDMMic_gain() * PDMMic_gain();
  }
  int err = prepare();
  if (err < 0) return err;
  if (!PDMMic_capture_at(rate, true)) {
    ToneListener_stop();
    return TONE_LISTENER_NO_RATE;
  }
  goertzel = g;
  reset_events(rate, min_ms);
  __sync_synchronize();
  mode = MODE_WATCH;
  ESP_LOGI(TAG, "watching %d frequencies at %luHz, window %d samples", g.count, (unsigned long)rate, g.window);
  return 0;
}

int
ToneListener_pitch(int lo, int hi, int min_ms, int cents)
{
  uint32_t rate = PDMMic_rate();
  if (rate == 0) return TONE_LISTENER_NO_MICROPHONE;
  TonePitch p;
  if (min_ms < 0 || TonePitch_init(&p, (int)rate, lo, hi, cents, diff, TONE_PITCH_DIFF_MAX) < 0) {
    return TONE_LISTENER_BAD_ARGUMENTS;
  }
  int err = prepare();
  if (err < 0) return err;
  if (!PDMMic_capture_at(rate, true)) {
    ToneListener_stop();
    return TONE_LISTENER_NO_RATE;
  }
  pitch = p;
  reset_events(rate, min_ms);
  __sync_synchronize();
  mode = MODE_PITCH;
  ESP_LOGI(TAG, "hearing notes %d to %d", lo, hi);
  return 0;
}

bool
ToneListener_poll(int32_t *value, uint32_t *ms)
{
  if (mode == MODE_OFF) return false;
  ToneEvent e;
  portENTER_CRITICAL(&mux);
  bool got = ToneEvents_pop(&events, &e);
  portEXIT_CRITICAL(&mux);
  if (!got) return false;
  *value = e.value;
  *ms = e.ms;
  return true;
}

bool
ToneListener_current(int32_t *value, uint32_t *ms)
{
  if (mode == MODE_OFF) return false;
  portENTER_CRITICAL(&mux);
  ToneEvent run = ToneEvents_current(&events);
  portEXIT_CRITICAL(&mux);
  *value = run.value;
  *ms = run.ms;
  return true;
}

int
ToneListener_levels(int *out, int max)
{
  if (mode == MODE_OFF) return 0;
  portENTER_CRITICAL(&mux);
  int count = level_count < max ? level_count : max;
  memcpy(out, levels, sizeof(int) * (size_t)count);
  portEXIT_CRITICAL(&mux);
  return count;
}

void
ToneListener_stats(uint32_t *dropped, uint32_t *lost, uint32_t *took_us)
{
  portENTER_CRITICAL(&mux);
  *dropped = events.dropped;
  portEXIT_CRITICAL(&mux);
  *lost = lost_bytes / sizeof(int16_t);
  *took_us = longest_us;
}

void
ToneListener_stop(void)
{
  mode = MODE_OFF;
  PDMMic_capture_at(PDMMic_rate(), false);
}

void
ToneListener_feed(const int16_t *samples, size_t count)
{
  if (mode == MODE_OFF || !stream) return;
  size_t bytes = count * sizeof(int16_t);
  size_t sent = xStreamBufferSend(stream, samples, bytes, 0);
  if (sent < bytes) lost_bytes += (uint32_t)(bytes - sent);
}
