// Host tests of components/nunui/mic_filter.c (rake test:c): what ToneListener
// and the recording get of the microphone's samples.
#include <math.h>
#include <stdio.h>
#include <string.h>

#include "mic_filter.h"
#include "tone_core.h"

#define PI 3.14159265358979323846
#define OFFSET 1200
#define HIGH_RATE 48000
#define BASE_RATE 16000
#define SAMPLES 48000
#define GAIN 4

static int checks, failures;

#define CHECK(cond, ...) do { \
  checks++; \
  if (!(cond)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } \
} while (0)

static double mix[SAMPLES];
static int16_t heard[SAMPLES];
static size_t heard_count;
static int16_t recorded[SAMPLES];
static size_t recorded_count;

static void
listen(const int16_t *samples, size_t count)
{
  memcpy(heard + heard_count, samples, count * sizeof(int16_t));
  heard_count += count;
}

static void
clear(void)
{
  for (int i = 0; i < SAMPLES; i++) mix[i] = OFFSET;
}

static void
add_tone(int rate, double hz, double amp)
{
  for (int i = 0; i < SAMPLES; i++) mix[i] += amp * sin(2 * PI * hz * i / rate);
}

// A second of the mix, or three of them at 16kHz, in the reader's chunks.
static void
run(bool high)
{
  static MicFilter f;
  static int16_t chunk[1536];
  size_t size = high ? 1536 : 512;
  MicFilter_init(&f, GAIN);
  heard_count = recorded_count = 0;
  for (size_t at = 0; at + size <= SAMPLES; at += size) {
    for (size_t i = 0; i < size; i++) chunk[i] = (int16_t)lrint(mix[at + i]);
    size_t n = MicFilter_process(&f, chunk, size, high, listen);
    memcpy(recorded + recorded_count, chunk, n * sizeof(int16_t));
    recorded_count += n;
  }
}

// The last quarter, when the average has long settled.
static double
mean(const int16_t *x, size_t count)
{
  double sum = 0;
  for (size_t i = count - count / 4; i < count; i++) sum += x[i];
  return sum / (double)(count / 4);
}

static double
amplitude(const int16_t *x, size_t count, int rate, double hz)
{
  double re = 0, im = 0;
  for (size_t i = count - count / 4; i < count; i++) {
    re += x[i] * cos(2 * PI * hz * (double)i / rate);
    im += x[i] * sin(2 * PI * hz * (double)i / rate);
  }
  return 2 * sqrt(re * re + im * im) / (double)(count / 4);
}

static void
test_at_16khz_both_get_the_gain(void)
{
  clear();
  add_tone(BASE_RATE, 1000, 200);
  run(false);
  CHECK(recorded_count == heard_count && memcmp(recorded, heard, heard_count * sizeof(int16_t)) == 0,
        "ToneListener and the recording got different samples");
  double a = amplitude(recorded, recorded_count, BASE_RATE, 1000);
  CHECK(fabs(a - 200 * GAIN) < 8, "1000Hz of 200 came out as %.1f", a);
  CHECK(fabs(mean(recorded, recorded_count)) < 5, "the offset is %.1f", mean(recorded, recorded_count));
}

static void
test_at_48khz_only_the_recording_gets_the_gain(void)
{
  clear();
  add_tone(HIGH_RATE, 1000, 200);
  add_tone(HIGH_RATE, 19000, 100);
  run(true);
  CHECK(recorded_count == heard_count / MIC_DECIMATOR_FACTOR, "%zu samples of %zu", recorded_count, heard_count);
  double a = amplitude(heard, heard_count, HIGH_RATE, 19000);
  CHECK(fabs(a - 100) < 2, "ToneListener got 19000Hz of 100 as %.1f", a);
  a = amplitude(heard, heard_count, HIGH_RATE, 1000);
  CHECK(fabs(a - 200) < 2, "ToneListener got 1000Hz of 200 as %.1f", a);
  CHECK(fabs(mean(heard, heard_count)) < 2, "ToneListener got an offset of %.1f", mean(heard, heard_count));
  a = amplitude(recorded, recorded_count, BASE_RATE, 1000);
  CHECK(fabs(a - 200 * GAIN) < 10, "the recording got 1000Hz of 200 as %.1f", a);
  a = amplitude(recorded, recorded_count, BASE_RATE, 3000);
  CHECK(a < 4, "19000Hz folded into the recording, as %.1f", a);
  CHECK(fabs(mean(recorded, recorded_count)) < 8, "the recording got an offset of %.1f", mean(recorded, recorded_count));
}

// With the gain, both would clip, and the music would drown the tone.
static void
test_loud_music_does_not_clip_a_high_tone(void)
{
  clear();
  add_tone(HIGH_RATE, 1000, 20000);
  add_tone(HIGH_RATE, 19000, 500);
  run(true);
  double a = amplitude(heard, heard_count, HIGH_RATE, 19000);
  CHECK(fabs(a - 500) < 5, "19000Hz of 500 came out as %.1f", a);
}

// The offset would leak into the noise reference below 110Hz.
static void
test_a_faint_high_tone_is_heard_beside_a_low_frequency(void)
{
  int freqs[] = { 110, 19000 };
  int sizes[] = { 2 };
  ToneGoertzel g;
  CHECK(ToneGoertzel_init(&g, HIGH_RATE, freqs, sizes, 1) == 0, "ToneGoertzel_init failed");
  for (int i = 0; i < g.count; i++) g.min_power[i] /= GAIN * GAIN;
  clear();
  add_tone(HIGH_RATE, 19000, 10);
  run(true);
  int windows = 0, found = 0;
  for (size_t at = heard_count / 2; at + (size_t)g.window <= heard_count; at += (size_t)g.window) {
    windows++;
    if (ToneGoertzel_judge(&g, heard + at) == 1) found++;
  }
  CHECK(windows > 0 && found == windows, "heard in %d of %d windows", found, windows);
}

int
main(void)
{
  test_at_16khz_both_get_the_gain();
  test_at_48khz_only_the_recording_gets_the_gain();
  test_loud_music_does_not_clip_a_high_tone();
  test_a_faint_high_tone_is_heard_beside_a_low_frequency();
  printf("mic_filter: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
