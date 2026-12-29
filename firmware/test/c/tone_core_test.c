// Host tests of tone_core.c (rake test:c). Made-up signals go through the
// estimators and ToneEvents as the listener task feeds them on the device.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tone_core.h"

#define PI 3.14159265358979
#define MAX_SAMPLES (48000 * 4)
#define MAX_EVENTS 256

static int failures;
static int checks;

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

static int16_t pcm[MAX_SAMPLES];
static float mix[MAX_SAMPLES];
static int length;
static ToneEvent events[MAX_EVENTS];
static int event_count;

static double
noise(void)
{
  // Roughly Gaussian, from the sum of uniform values.
  double s = 0;
  for (int i = 0; i < 12; i++) s += (double)rand() / RAND_MAX;
  return s - 6.0;
}

static void
clear_signal(void)
{
  memset(mix, 0, sizeof(mix));
  length = 0;
}

// Adds a sine of `amp` from `start` for `count` samples.
static void
add_tone(int rate, double hz, double amp, int start, int count)
{
  for (int i = 0; i < count && start + i < MAX_SAMPLES; i++) {
    mix[start + i] += (float)(amp * sin(2 * PI * hz * (start + i) / rate));
  }
  if (start + count > length) length = start + count;
}

static void
add_noise(double rms)
{
  for (int i = 0; i < length; i++) mix[i] += (float)(rms * noise());
}

static void
finish_signal(void)
{
  for (int i = 0; i < length; i++) {
    float v = mix[i];
    if (v > 32767) v = 32767;
    if (v < -32768) v = -32768;
    pcm[i] = (int16_t)lrintf(v);
  }
}

static void
collect(ToneEvents *e)
{
  // The run still open at the end counts too.
  ToneEvents_add(e, TONE_NONE, (uint32_t)(e->min_samples + 1), false);
  ToneEvents_add(e, TONE_NONE + 1, (uint32_t)(e->min_samples + 1), false);
  event_count = 0;
  ToneEvent ev;
  while (ToneEvents_pop(e, &ev) && event_count < MAX_EVENTS) events[event_count++] = ev;
}

static void
run_goertzel(int rate, const int *freqs, const int *sizes, int groups, int min_ms)
{
  ToneGoertzel g;
  ToneEvents e;
  int err = ToneGoertzel_init(&g, rate, freqs, sizes, groups);
  CHECK(err == 0, "ToneGoertzel_init failed");
  ToneEvents_init(&e, rate, (uint32_t)min_ms);
  for (int at = 0; at + g.window <= length; at += g.window) {
    ToneEvents_add(&e, ToneGoertzel_judge(&g, &pcm[at]), (uint32_t)g.window, false);
  }
  collect(&e);
}

static void
run_pitch(int rate, int lo, int hi, int min_ms)
{
  static float diff[TONE_PITCH_DIFF_MAX];
  TonePitch p;
  ToneEvents e;
  int err = TonePitch_init(&p, rate, lo, hi, 40, diff, TONE_PITCH_DIFF_MAX);
  CHECK(err == 0, "TonePitch_init failed");
  ToneEvents_init(&e, rate, (uint32_t)min_ms);
  for (int at = 0; at + TONE_PITCH_WINDOW <= length; at += TONE_PITCH_HOP) {
    bool onset = false;
    int32_t v = TonePitch_judge(&p, &pcm[at], &onset);
    ToneEvents_add(&e, v, TONE_PITCH_HOP, onset);
  }
  collect(&e);
}

// The values of the events that are not silence, in order.
static int
values(int32_t *out, int max, uint32_t min_ms)
{
  int n = 0;
  for (int i = 0; i < event_count && n < max; i++) {
    if (events[i].value != TONE_NONE && events[i].value != TONE_NONE + 1 && events[i].ms >= min_ms) {
      out[n++] = events[i].value;
    }
  }
  return n;
}

// ---- events ----

static void
check_current(const ToneEvents *e, int32_t value, uint32_t ms)
{
  ToneEvent run = ToneEvents_current(e);
  CHECK(run.value == value && run.ms == ms, "current: [%d, %u], want [%d, %u]", run.value, run.ms, value, ms);
}

// The run that goes on is told of before it is an event.
static void
test_the_current_run_is_told_while_it_goes_on(void)
{
  ToneEvents e;
  ToneEvent ev;
  ToneEvents_init(&e, 16000, 60);
  check_current(&e, TONE_NONE, 0);
  ToneEvents_add(&e, TONE_NONE, 16000, false);
  check_current(&e, TONE_NONE, 1000);
  // Not yet a value, as it has not lasted min_ms.
  ToneEvents_add(&e, 60, 256, false);
  check_current(&e, TONE_NONE, 1016);
  ToneEvents_add(&e, 60, 16000 * 7 - 256, false);
  check_current(&e, 60, 7000);
  CHECK(ToneEvents_pop(&e, &ev) && ev.value == TONE_NONE && ev.ms == 1000, "the silence before did not end");
  CHECK(!ToneEvents_pop(&e, &ev), "the note that goes on is an event already");
  ToneEvents_add(&e, TONE_NONE, 16000 * 5, false);
  check_current(&e, TONE_NONE, 5000);
}

// The first value too is a wobble when it is shorter than min_ms.
static void
test_a_short_first_value_is_no_event(void)
{
  ToneEvents e;
  ToneEvents_init(&e, 16000, 60);
  ToneEvents_add(&e, 60, 256, false);
  for (int i = 0; i < 4; i++) ToneEvents_add(&e, TONE_NONE, 256, false);
  ToneEvents_add(&e, 62, 1024, false);
  ToneEvent ev;
  CHECK(ToneEvents_pop(&e, &ev) && ev.value == TONE_NONE && ev.ms == 80, "first: [%d, %u], want [none, 80]",
        ev.value, ev.ms);
  CHECK(!ToneEvents_pop(&e, &ev), "more events: [%d, %u]", ev.value, ev.ms);

  // A first value that lasts is the first event, with nothing before it.
  ToneEvents_init(&e, 16000, 60);
  ToneEvents_add(&e, 60, 2048, false);
  ToneEvents_add(&e, TONE_NONE, 1024, false);
  CHECK(ToneEvents_pop(&e, &ev) && ev.value == 60 && ev.ms == 128, "lasting first: [%d, %u], want [60, 128]",
        ev.value, ev.ms);
}

// ---- watching frequencies ----

static void
test_touch_tones_read_as_row_and_column(void)
{
  static const int freqs[] = { 697, 770, 852, 941, 1209, 1336, 1477 };
  static const int sizes[] = { 4, 3 };
  // 0 to 9 as [row, column] on the keypad.
  static const int keys[10][2] = { { 3, 1 }, { 0, 0 }, { 0, 1 }, { 0, 2 }, { 1, 0 },
                                   { 1, 1 }, { 1, 2 }, { 2, 0 }, { 2, 1 }, { 2, 2 } };
  int rate = 16000;
  clear_signal();
  for (int k = 0; k < 10; k++) {
    int start = k * rate * 15 / 100; // 100ms of tone and 50ms of gap
    add_tone(rate, freqs[keys[k][0]], 6000, start, rate / 10);
    add_tone(rate, freqs[4 + keys[k][1]], 6000, start, rate / 10);
  }
  length += rate / 10;
  add_noise(300);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 2, 40);
  int32_t got[20];
  int n = values(got, 20, 0);
  CHECK(n == 10, "touch tones: %d events, want 10", n);
  for (int k = 0; k < n && k < 10; k++) {
    int32_t want = keys[k][0] | (keys[k][1] << TONE_GROUP_BITS);
    CHECK(got[k] == want, "touch tone %d: got %d, want %d", k, got[k], want);
  }
}

// A phone's small speaker adds harmonics: the second at half the amplitude
// (-6dB) still reads as the key.
static void
test_touch_tones_from_a_small_speaker_read_too(void)
{
  static const int freqs[] = { 697, 770, 852, 941, 1209, 1336, 1477 };
  static const int sizes[] = { 4, 3 };
  int rate = 16000;
  clear_signal();
  for (int r = 0; r < 4; r++) {
    for (int c = 0; c < 3; c++) {
      int start = (r * 3 + c) * rate * 15 / 100;
      add_tone(rate, freqs[r], 4000, start, rate / 10);
      add_tone(rate, freqs[r] * 2, 2000, start, rate / 10);
      add_tone(rate, freqs[4 + c], 3000, start, rate / 10);
      add_tone(rate, freqs[4 + c] * 2, 1500, start, rate / 10);
    }
  }
  length += rate / 10;
  add_noise(200);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 2, 40);
  int32_t got[20];
  int n = values(got, 20, 0);
  CHECK(n == 12, "touch tones with harmonics: %d events, want 12", n);
  for (int k = 0; k < n && k < 12; k++) {
    int32_t want = (k / 3) | ((k % 3) << TONE_GROUP_BITS);
    CHECK(got[k] == want, "touch tone with harmonics %d: got %d, want %d", k, got[k], want);
  }
}

// A watched frequency that is twice another is a signal of its own, not
// the other's harmonic, even when it is the stronger.
static void
test_a_frequency_twice_another_is_no_harmonic(void)
{
  static const int freqs[] = { 500, 1000 };
  static const int sizes[] = { 1, 1 };
  int rate = 16000;
  clear_signal();
  add_tone(rate, 500, 2000, 0, rate / 2);
  add_tone(rate, 1000, 4000, 0, rate / 2);
  add_noise(100);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 2, 40);
  int32_t got[10];
  int n = values(got, 10, 0);
  CHECK(n == 1 && got[0] == 0, "500Hz with a louder 1000Hz: %d events, first %d", n, n > 0 ? got[0] : -1);
}

// A start tone and 7 bits of 125ms, at 48kHz, in noise 20dB below.
static void
test_a_penlight_signal_reads_its_bits(void)
{
  static const int freqs[] = { 18500, 18750, 19000 }; // start, 0, 1
  static const int sizes[] = { 3 };
  static const int bits[] = { 1, 0, 1, 1, 0, 0, 1 };
  int rate = 48000;
  int bit = rate / 8;
  clear_signal();
  add_tone(rate, freqs[0], 3000, 0, bit);
  for (int i = 0; i < 7; i++) add_tone(rate, freqs[1 + bits[i]], 3000, bit * (i + 1), bit);
  length += bit;
  add_noise(3000 / sqrt(2) / 10);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 1, 24);
  // Runs of the same bit come as one event: count bits from the ms.
  int read[16];
  int n = 0;
  for (int i = 0; i < event_count; i++) {
    int32_t v = events[i].value;
    if (v < 0 || v > 2) continue;
    int times = (int)((events[i].ms + 62) / 125);
    for (int t = 0; t < times && n < 16; t++) read[n++] = v;
  }
  CHECK(n == 8, "penlight: %d bits, want 8", n);
  CHECK(n > 0 && read[0] == 0, "penlight: no start tone first");
  for (int i = 0; i < 7 && i + 1 < n; i++) {
    CHECK(read[i + 1] == 1 + bits[i], "penlight bit %d: got %d, want %d", i, read[i + 1] - 1, bits[i]);
  }
}

// A voice-like sound: a pitch that moves, with many harmonics.
static void
add_voice(int rate, double amp, int start, int count)
{
  double phase = 0;
  for (int i = 0; i < count; i++) {
    // Intonation moves the pitch by several semitones a second.
    double hz = 160 + 50 * sin(2 * PI * 1.5 * i / rate) + 20 * sin(2 * PI * 4.3 * i / rate);
    phase += 2 * PI * hz / rate;
    double v = 0;
    for (int h = 1; h <= 20; h++) {
      double f = hz * h;
      double formant = exp(-pow((f - 700) / 300, 2)) + 0.6 * exp(-pow((f - 1200) / 300, 2)) + 0.1;
      v += formant * sin(h * phase) / h;
    }
    mix[start + i] += (float)(amp * v);
  }
  if (start + count > length) length = start + count;
}

static void
test_silence_and_voice_are_no_tone(void)
{
  static const int freqs[] = { 697, 770, 852, 941, 1209, 1336, 1477 };
  static const int sizes[] = { 4, 3 };
  int rate = 16000;
  clear_signal();
  length = rate;
  add_noise(20);
  add_voice(rate, 4000, rate, rate * 2);
  finish_signal();
  // Touch tones last 40ms or more, so that a voice crossing them is not one.
  run_goertzel(rate, freqs, sizes, 2, 40);
  int32_t got[20];
  int n = values(got, 20, 0);
  CHECK(n == 0, "silence and voice: %d tone events", n);
}

// A low frequency beside a far one: the window is long enough for the noise
// reference to stay apart from it.
static void
test_a_low_frequency_reads_beside_a_far_one(void)
{
  static const int freqs[] = { 100, 1000 };
  static const int sizes[] = { 2 };
  int rate = 16000;
  clear_signal();
  add_tone(rate, 100, 5000, 0, rate / 2);
  add_tone(rate, 1000, 5000, rate / 2, rate / 2);
  add_noise(30);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 1, 24);
  int32_t got[10];
  int n = values(got, 10, 0);
  CHECK(n == 2 && got[0] == 0 && got[1] == 1, "100Hz then 1000Hz: %d events, first %d", n, n ? got[0] : -1);
}

static void
test_a_faint_tone_counts_only_when_high(void)
{
  int freqs[] = { 1000, 19000 };
  int sizes[] = { 2 };
  int rate = 48000;
  int32_t got[2];
  clear_signal();
  add_tone(rate, 1000, 20, 0, rate / 4);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 1, 40);
  int n = values(got, 2, 0);
  CHECK(n == 0, "1000Hz of 20 was heard");
  clear_signal();
  add_tone(rate, 19000, 15, 0, rate / 4);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 1, 40);
  n = values(got, 2, 0);
  CHECK(n == 1 && got[0] == 1, "19000Hz of 15 was not heard");
  clear_signal();
  add_tone(rate, 19000, 7, 0, rate / 4);
  finish_signal();
  run_goertzel(rate, freqs, sizes, 1, 40);
  n = values(got, 2, 0);
  CHECK(n == 0, "19000Hz of 7 was heard");
}

static void
test_bad_frequencies_are_refused(void)
{
  ToneGoertzel g;
  int one[] = { 50 };
  int same[] = { 1000, 1000 };
  int high[] = { 7900 };
  int sizes1[] = { 1 }, sizes2[] = { 2 };
  CHECK(ToneGoertzel_init(&g, 16000, one, sizes1, 1) < 0, "50Hz was taken");
  CHECK(ToneGoertzel_init(&g, 16000, same, sizes2, 1) < 0, "the same frequency twice was taken");
  CHECK(ToneGoertzel_init(&g, 16000, high, sizes1, 1) < 0, "7900Hz at 16kHz was taken");
}

// ---- hearing the pitch ----

// A struck string: harmonics 1 to 6, the fundamental weaker for low notes,
// fading after each strike.
static void
add_note(int rate, int midi, double amp, int start, int count)
{
  double hz = 440 * pow(2, (midi - 69) / 12.0);
  double fundamental = midi < 60 ? 0.3 : (midi < 72 ? 0.6 : 1.0);
  for (int i = 0; i < count; i++) {
    double t = (double)i / rate;
    double env = exp(-t * 3);
    double v = fundamental * sin(2 * PI * hz * t);
    for (int h = 2; h <= 6; h++) v += sin(2 * PI * hz * h * t) / h;
    mix[start + i] += (float)(amp * env * v);
  }
  if (start + count > length) length = start + count;
}

static void
test_the_white_keys_from_c3_to_c7_read_as_their_notes(void)
{
  static const int steps[] = { 0, 2, 4, 5, 7, 9, 11 };
  int rate = 16000;
  int note = rate * 3 / 10;
  int keys[40];
  int count = 0;
  for (int octave = 48; octave < 96; octave += 12) {
    for (int s = 0; s < 7; s++) keys[count++] = octave + steps[s];
  }
  keys[count++] = 96;
  clear_signal();
  for (int i = 0; i < count; i++) add_note(rate, keys[i], 8000, i * note, note);
  add_noise(30);
  finish_signal();
  run_pitch(rate, 36, 108, 60);
  int32_t got[80];
  int n = values(got, 80, 60);
  CHECK(n == count, "scale: %d notes, want %d", n, count);
  for (int i = 0; i < n && i < count; i++) {
    CHECK(got[i] == keys[i], "scale note %d: got %d, want %d", i, got[i], keys[i]);
  }
}

// Every note in the range, as a pure tone and with harmonics, also when the
// range has only high notes: a high note's period is a few samples, which
// the estimate between samples has to get right.
static void
test_every_note_reads_as_itself(void)
{
  static float diff[TONE_PITCH_DIFF_MAX];
  int rate = 16000;
  for (int harmonics = 0; harmonics < 2; harmonics++) {
    for (int n = 36; n <= 108; n++) {
      double hz = 440 * pow(2, (n - 69) / 12.0);
      for (int i = 0; i < TONE_PITCH_WINDOW * 2; i++) {
        double v = sin(2 * PI * hz * i / rate);
        for (int h = 2; harmonics && h <= 4 && hz * h < rate / 2; h++) v += sin(2 * PI * hz * h * i / rate) / h;
        pcm[i] = (int16_t)lrint(5000 * v);
      }
      int lows[] = { 36, 96 };
      for (int r = 0; r < 2; r++) {
        if (n < lows[r]) continue;
        TonePitch p;
        TonePitch_init(&p, rate, lows[r], 108, 40, diff, TONE_PITCH_DIFF_MAX);
        int right = 0;
        for (int at = 0; at + TONE_PITCH_WINDOW <= TONE_PITCH_WINDOW * 2; at += TONE_PITCH_HOP) {
          bool onset;
          if (TonePitch_judge(&p, &pcm[at], &onset) == n) right++;
        }
        CHECK(right == 5, "note %d (harmonics %d, from %d): %d of 5 windows, %.1fHz", n, harmonics, lows[r], right,
              (double)p.last_hz);
      }
    }
  }
}

// A pure tone off by up to 35 cents is still its note, and not the octave
// below, also at a period of a few samples.
static void
test_a_detuned_pure_tone_reads_as_its_note(void)
{
  static float diff[TONE_PITCH_DIFF_MAX];
  int rate = 16000;
  int wrong = 0;
  for (int n = 36; n <= 108; n++) {
    for (int c = -35; c <= 35; c += 5) {
      double hz = 440 * pow(2, (n - 69 + c / 100.0) / 12.0);
      for (int i = 0; i < TONE_PITCH_WINDOW * 2; i++) pcm[i] = (int16_t)lrint(5000 * sin(2 * PI * hz * i / rate));
      TonePitch p;
      TonePitch_init(&p, rate, 36, 108, 40, diff, TONE_PITCH_DIFF_MAX);
      for (int at = 0; at + TONE_PITCH_WINDOW <= TONE_PITCH_WINDOW * 2; at += TONE_PITCH_HOP) {
        bool onset;
        int32_t v = TonePitch_judge(&p, &pcm[at], &onset);
        if (v != n && wrong++ < 5) printf("  note %d %+d cents: read %d, %.1fHz\n", n, c, v, (double)p.last_hz);
      }
    }
  }
  CHECK(wrong == 0, "detuned pure tones: %d windows wrong", wrong);
}

// A fundamental much weaker than its second harmonic, as a phone's speaker
// plays a low note or as the note fades, is still that note and not the
// octave above (up to A4: higher notes keep their fundamental).
static void
test_a_weak_fundamental_is_not_the_octave_above(void)
{
  static float diff[TONE_PITCH_DIFF_MAX];
  int rate = 16000;
  static const double weak[] = { 0.3, 0.2, 0.1, 0.05 };
  static const int notes[] = { 55, 60, 62, 64, 67, 69 };
  for (int w = 0; w < 4; w++) {
    for (int k = 0; k < 6; k++) {
      double hz = 440 * pow(2, (notes[k] - 69) / 12.0);
      for (int i = 0; i < TONE_PITCH_WINDOW * 2; i++) {
        double t = (double)i / rate;
        double v = weak[w] * sin(2 * PI * hz * t) + sin(2 * PI * 2 * hz * t) + 0.4 * sin(2 * PI * 3 * hz * t) +
                   0.3 * sin(2 * PI * 4 * hz * t);
        pcm[i] = (int16_t)lrint(4000 * v);
      }
      TonePitch p;
      TonePitch_init(&p, rate, 48, 96, 40, diff, TONE_PITCH_DIFF_MAX);
      int right = 0;
      for (int at = 0; at + TONE_PITCH_WINDOW <= TONE_PITCH_WINDOW * 2; at += TONE_PITCH_HOP) {
        bool onset;
        if (TonePitch_judge(&p, &pcm[at], &onset) == notes[k]) right++;
      }
      CHECK(right == 5, "note %d with the fundamental at %.2f: %d of 5 windows, %.1fHz", notes[k], weak[w], right,
            (double)p.last_hz);
    }
  }
}

static void
test_the_same_key_twice_is_two_events(void)
{
  int rate = 16000;
  clear_signal();
  add_note(rate, 64, 8000, 0, rate / 2);
  add_note(rate, 64, 8000, rate / 2, rate / 2);
  finish_signal();
  run_pitch(rate, 36, 108, 60);
  int32_t got[10];
  int n = values(got, 10, 60);
  CHECK(n == 2 && got[0] == 64 && got[1] == 64, "the same key twice: %d events", n);
}

// Strikes of the same key closer than min_ms are no runs of their own: no
// event is shorter than min_ms.
static void
test_strikes_closer_than_min_ms_make_no_short_events(void)
{
  int rate = 16000;
  clear_signal();
  add_tone(rate, 440, 4000, 0, rate * 4 / 10);
  // Then four strikes 96ms apart, each fading fast (to a fifth by the next).
  int strike = rate * 96 / 1000;
  for (int k = 0; k < 4; k++) {
    int start = rate * 4 / 10 + k * strike;
    for (int i = 0; i < strike; i++) {
      mix[start + i] += (float)(8000 * exp(-(double)i / rate * 17) * sin(2 * PI * 440 * (start + i) / rate));
    }
  }
  length = rate * 15 / 10;
  finish_signal();
  run_pitch(rate, 48, 84, 200);
  int shorter = 0, notes = 0;
  for (int i = 0; i < event_count; i++) {
    if (events[i].value != 69) continue;
    notes++;
    if (events[i].ms < 200) shorter++;
  }
  CHECK(notes >= 1 && shorter == 0, "strikes 96ms apart with min_ms 200: %d of %d A4 events shorter", shorter, notes);
}

// A louder other note right after one: the window still holds mostly the
// first when the onset comes, but it is one change, not the first struck
// again.
static void
test_a_louder_next_note_is_not_the_last_struck_again(void)
{
  int rate = 16000;
  clear_signal();
  add_tone(rate, 440 * pow(2, (60 - 69) / 12.0), 1000, 0, rate * 3 / 10);
  add_tone(rate, 440 * pow(2, (62 - 69) / 12.0), 8000, rate * 3 / 10, rate * 3 / 10);
  length = rate;
  finish_signal();
  run_pitch(rate, 48, 84, 60);
  int32_t got[10];
  int n = values(got, 10, 0);
  CHECK(n == 2 && got[0] == 60 && got[1] == 62, "C4 then a louder D4: %d events, first %d", n, n > 0 ? got[0] : -1);
}

// A note above the range is no note, not the one an octave below it.
static void
test_a_note_above_the_range_is_no_note(void)
{
  int rate = 16000;
  int32_t got[10];
  for (int midi = 85; midi <= 108; midi++) {
    clear_signal();
    add_tone(rate, 440 * pow(2, (midi - 69) / 12.0), 5000, 0, rate / 2);
    finish_signal();
    run_pitch(rate, 48, 84, 60);
    int n = values(got, 10, 0);
    CHECK(n == 0, "MIDI %d with notes 48..84: %d events, first %d", midi, n, n > 0 ? got[0] : -1);
  }
}

// A struck note fades below the loudness a note needs to start long before
// it is let go (a piano from a phone), and is heard on while it reads the
// same. It starts at an RMS of about 650, passes 150 at 0.5s and 50 at 0.85s.
static void
test_a_fading_note_is_heard_to_its_end(void)
{
  int rate = 16000;
  clear_signal();
  add_note(rate, 67, 1000, 0, rate * 2);
  add_noise(20);
  finish_signal();
  run_pitch(rate, 48, 84, 60);
  int32_t got[10];
  int n = values(got, 10, 0);
  uint32_t ms = 0;
  for (int i = 0; i < event_count; i++) {
    if (events[i].value == 67) ms = events[i].ms;
  }
  CHECK(n == 1 && got[0] == 67 && ms >= 750, "a fading G4: %d events, %ums", n, (unsigned)ms);
}

// What is quiet holds no note that was not there: noise after a note ends
// it, and a quiet note alone starts none.
static void
test_quiet_sound_starts_no_note(void)
{
  int rate = 16000;
  clear_signal();
  add_tone(rate, 392, 600, 0, rate / 2);
  length = rate * 3 / 2;
  add_noise(100);
  finish_signal();
  run_pitch(rate, 48, 84, 60);
  int32_t got[10];
  int n = values(got, 10, 0);
  uint32_t ms = 0;
  for (int i = 0; i < event_count; i++) {
    if (events[i].value == 67) ms = events[i].ms;
  }
  CHECK(n == 1 && got[0] == 67 && ms <= 600, "a note then noise: %d events, G4 %ums", n, (unsigned)ms);

  clear_signal();
  add_tone(rate, 392, 140, 0, rate);
  add_noise(20);
  finish_signal();
  run_pitch(rate, 48, 84, 60);
  CHECK(values(got, 10, 0) == 0, "a quiet note alone was heard");
}

// Noise has no pitch. A voice has one, but speech moves it, so that it holds
// no note as long as a played one (300ms or more).
static void
test_noise_and_voice_hold_no_note(void)
{
  int rate = 16000;
  clear_signal();
  length = rate;
  add_noise(2000);
  finish_signal();
  run_pitch(rate, 36, 108, 60);
  int32_t got[10];
  CHECK(values(got, 10, 0) == 0, "noise: notes were heard");

  clear_signal();
  add_voice(rate, 4000, 0, rate * 2);
  finish_signal();
  run_pitch(rate, 36, 108, 60);
  int long_notes = 0;
  for (int i = 0; i < event_count; i++) {
    if (events[i].value >= 36 && events[i].value <= 108 && events[i].ms >= 300) long_notes++;
  }
  CHECK(long_notes == 0, "voice: %d notes of 300ms or more", long_notes);
}

int
main(void)
{
  srand(1);
  test_the_current_run_is_told_while_it_goes_on();
  test_a_short_first_value_is_no_event();
  test_touch_tones_read_as_row_and_column();
  test_touch_tones_from_a_small_speaker_read_too();
  test_a_frequency_twice_another_is_no_harmonic();
  test_a_penlight_signal_reads_its_bits();
  test_silence_and_voice_are_no_tone();
  test_a_low_frequency_reads_beside_a_far_one();
  test_a_faint_tone_counts_only_when_high();
  test_bad_frequencies_are_refused();
  test_the_white_keys_from_c3_to_c7_read_as_their_notes();
  test_every_note_reads_as_itself();
  test_a_detuned_pure_tone_reads_as_its_note();
  test_a_weak_fundamental_is_not_the_octave_above();
  test_the_same_key_twice_is_two_events();
  test_strikes_closer_than_min_ms_make_no_short_events();
  test_a_louder_next_note_is_not_the_last_struck_again();
  test_a_note_above_the_range_is_no_note();
  test_a_fading_note_is_heard_to_its_end();
  test_quiet_sound_starts_no_note();
  test_noise_and_voice_hold_no_note();
  printf("tone_core: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
