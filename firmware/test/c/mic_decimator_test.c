// Host test of components/nunui/mic_decimator.c (rake test:c).
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mic_decimator.h"

#define PI 3.14159265358979
#define RATE 48000
#define SAMPLES 14400 // 300ms

static int checks, failures;
#define CHECK(cond, ...)                                                                                               \
  do {                                                                                                                 \
    checks++;                                                                                                          \
    if (!(cond)) {                                                                                                     \
      failures++;                                                                                                      \
      printf("FAIL %s:%d: ", __FILE__, __LINE__);                                                                      \
      printf(__VA_ARGS__);                                                                                             \
      printf("\n");                                                                                                    \
    }                                                                                                                  \
  } while (0)

static int16_t in[SAMPLES];
static int16_t out[SAMPLES];

static void
sine(double hz, double amp)
{
  for (int i = 0; i < SAMPLES; i++) in[i] = (int16_t)lrint(amp * sin(2 * PI * hz * i / RATE));
}

// How many dB the output stands above the sine of amp that went in.
static double
gain_db(double hz)
{
  const double amp = 10000;
  sine(hz, amp);
  MicDecimator d;
  MicDecimator_init(&d);
  size_t n = MicDecimator_process(&d, in, SAMPLES, out);
  // After the filter has filled.
  double sum = 0;
  size_t from = MIC_DECIMATOR_TAPS / MIC_DECIMATOR_FACTOR;
  for (size_t i = from; i < n; i++) sum += (double)out[i] * out[i];
  return 10 * log10(sum / (double)(n - from) / (amp * amp / 2) + 1e-12);
}

static void
test_speech_passes(void)
{
  static const int hz[] = { 50, 300, 1000, 3000, 5000, 6500, 7000 };
  for (size_t i = 0; i < sizeof(hz) / sizeof(hz[0]); i++) {
    double db = gain_db(hz[i]);
    CHECK(fabs(db) < 0.2, "%dHz comes out at %.2fdB", hz[i], db);
  }
  double top = gain_db(7500);
  CHECK(top > -1.0, "7500Hz comes out at %.2fdB", top);
}

static void
test_what_would_fold_is_removed(void)
{
  for (int hz = 9000; hz < 24000; hz += 250) {
    double db = gain_db(hz);
    CHECK(db < -50, "%dHz comes out at %.1fdB", hz, db);
  }
}

static void
test_any_chunks_give_the_same(void)
{
  static int16_t whole[SAMPLES];
  sine(440, 12000);
  for (int i = 0; i < SAMPLES; i++) in[i] = (int16_t)(in[i] + (i * 7919) % 2000);
  MicDecimator d;
  MicDecimator_init(&d);
  size_t n = MicDecimator_process(&d, in, SAMPLES, whole);
  CHECK(n == SAMPLES / 3, "%zu samples, want %d", n, SAMPLES / 3);
  MicDecimator_init(&d);
  size_t at = 0, written = 0;
  static const size_t sizes[] = { 1, 1536, 2, 7, 500, 1024 };
  for (int k = 0; at < SAMPLES; k++) {
    size_t size = sizes[k % 6];
    if (size > SAMPLES - at) size = SAMPLES - at;
    written += MicDecimator_process(&d, in + at, size, out + written);
    at += size;
  }
  CHECK(written == n && memcmp(out, whole, n * sizeof(int16_t)) == 0, "chunks give %zu samples, or others", written);
  // In place, as the reader does it.
  MicDecimator_init(&d);
  MicDecimator_process(&d, in, SAMPLES, in);
  CHECK(memcmp(in, whole, n * sizeof(int16_t)) == 0, "in place gives other samples");
}

static void
test_loud_sound_is_clipped(void)
{
  // A step overshoots what 16 bits hold.
  for (int i = 0; i < SAMPLES; i++) in[i] = (i / 600) % 2 ? 32767 : -32768;
  MicDecimator d;
  MicDecimator_init(&d);
  size_t n = MicDecimator_process(&d, in, SAMPLES, out);
  int wrapped = 0;
  // 50 samples after each step it has settled on the side that went in.
  for (size_t i = 0; i < n; i++) {
    if (i % 200 < 50) continue;
    int want = (i / 200) % 2 ? 32767 : -32768;
    if (abs(out[i] - want) > 700) wrapped++;
  }
  CHECK(wrapped == 0, "%d samples are off", wrapped);
}

int
main(void)
{
  test_speech_passes();
  test_what_would_fold_is_removed();
  test_any_chunks_give_the_same();
  test_loud_sound_is_clipped();
  printf("mic_decimator: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
