#ifndef TONE_CORE_DEFINED_H_
#define TONE_CORE_DEFINED_H_

// The parts of ToneListener that do not depend on ESP-IDF, so that the host
// tests (rake test:c) build them as they are.
//
// Two estimators look at one window of samples at a time and give a value:
// - ToneGoertzel watches given frequencies, in groups, and gives the index of
//   the strongest in each group (packed, TONE_GROUP_BITS a group).
// - TonePitch finds the pitch of a single note (YIN) and gives its MIDI number.
// ToneEvents puts the values of the windows together into events: runs of the
// same value, with how long each lasted.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TONE_NONE INT32_MIN
#define TONE_MAX_FREQS 16
// Higher than this needs more than 16kHz, and may be fainter.
#define TONE_HIGH_HZ 7000
#define TONE_MAX_GROUPS 4
#define TONE_GROUP_BITS 5
#define TONE_EVENTS_MAX 64

typedef struct {
  int32_t value; // TONE_NONE while nothing was heard
  uint32_t ms;
} ToneEvent;

typedef struct {
  int rate;
  uint32_t min_samples;
  int32_t current;
  uint32_t current_samples;
  int32_t candidate;
  uint32_t candidate_samples;
  // An onset in the run waits until the window holds only what came after
  // it, since the note it starts may be another one still unheard.
  bool onset_pending;
  uint32_t onset_before; // samples of the run before the onset
  uint32_t onset_wait;   // samples still to wait
  ToneEvent queue[TONE_EVENTS_MAX];
  int head;
  int count;
  uint32_t dropped;
} ToneEvents;

void ToneEvents_init(ToneEvents *e, int rate, uint32_t min_ms);
// One window's value, `samples` long. With onset, a new run starts even with
// the same value (the same key struck again), once the windows after it hold
// only what came after it and still read the same value.
void ToneEvents_add(ToneEvents *e, int32_t value, uint32_t samples, bool onset);
bool ToneEvents_pop(ToneEvents *e, ToneEvent *out);
// The run that still goes on, which is no event yet, and how long it has
// lasted so far. TONE_NONE from the start until the first value that lasted.
ToneEvent ToneEvents_current(const ToneEvents *e);

typedef struct {
  int rate;
  int window; // samples, also the hop
  int count;  // frequencies
  int groups;
  int group_start[TONE_MAX_GROUPS + 1];
  float coeff[TONE_MAX_FREQS + 2]; // the last two are the noise references
  float harmonic[TONE_MAX_FREQS];  // of each frequency's second harmonic, or 0
  float power[TONE_MAX_FREQS + 2];
  float min_power[TONE_MAX_FREQS]; // quieter than this is no tone
  float noise_factor;  // the strongest is this many times the noise
  float second_factor; // and this many times the second in its group
} ToneGoertzel;

// freqs are given group by group, group_sizes[g] of each. Returns 0, or -1
// for bad arguments.
int ToneGoertzel_init(ToneGoertzel *g, int rate, const int *freqs, const int *group_sizes, int groups);
int32_t ToneGoertzel_judge(ToneGoertzel *g, const int16_t *x);
// How far each frequency of the last window stands above the noise, in tenths
// of a dB. Returns the count.
int ToneGoertzel_levels(const ToneGoertzel *g, int *tenths_db);

#define TONE_PITCH_WINDOW 1024
#define TONE_PITCH_HOP 256

typedef struct {
  int rate;
  int lo; // MIDI numbers
  int hi;
  int cents;
  int tau_min;
  int tau_max;
  float *diff; // TonePitch_diff_size floats: d, then the samples as floats
  float last_hz;
  int last_confidence; // 0 to 100
  float last_rms;      // of the last window
  float last_hop_energy;
  int32_t last_note;   // what the last window read, or TONE_NONE
} TonePitch;

// Returns the floats that diff needs for the range, or -1 for a bad range.
// TONE_PITCH_DIFF_MAX is enough for any range at 16kHz.
#define TONE_PITCH_DIFF_MAX 1024
int TonePitch_diff_size(int rate, int lo);
int TonePitch_init(TonePitch *p, int rate, int lo, int hi, int cents, float *diff, int diff_size);
// x is TONE_PITCH_WINDOW samples; the newest TONE_PITCH_HOP of them are the
// ones not seen before. Sets onset when the hop is 6dB louder than the last.
int32_t TonePitch_judge(TonePitch *p, const int16_t *x, bool *onset);

#ifdef __cplusplus
}
#endif

#endif /* TONE_CORE_DEFINED_H_ */
