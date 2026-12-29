// The parts of ToneListener that do not depend on ESP-IDF (see tone_core.h).
#include <math.h>
#include <string.h>

#include "tone_core.h"

// ---- events ----------------------------------------------------------------

void
ToneEvents_init(ToneEvents *e, int rate, uint32_t min_ms)
{
  memset(e, 0, sizeof(*e));
  e->rate = rate;
  e->min_samples = (uint32_t)((uint64_t)min_ms * (uint64_t)rate / 1000);
  e->current = TONE_NONE;
  e->candidate = TONE_NONE;
}

static void
push(ToneEvents *e, int32_t value, uint32_t samples)
{
  // Nothing before the first value that lasted.
  if (samples == 0) return;
  if (e->count == TONE_EVENTS_MAX) {
    e->head = (e->head + 1) % TONE_EVENTS_MAX;
    e->count--;
    e->dropped++;
  }
  ToneEvent *slot = &e->queue[(e->head + e->count) % TONE_EVENTS_MAX];
  slot->value = value;
  slot->ms = (uint32_t)((uint64_t)samples * 1000 / (uint64_t)e->rate);
  e->count++;
}

void
ToneEvents_add(ToneEvents *e, int32_t value, uint32_t samples, bool onset)
{
  // The run before the first value is silence of no length, so that the
  // first value too has to last min_ms.
  if (value == e->current) {
    // A wobble shorter than min_ms that came back belongs to the run.
    uint32_t added = e->candidate_samples + samples;
    e->current_samples += added;
    e->candidate_samples = 0;
    if (e->onset_pending) {
      if (added < e->onset_wait) {
        e->onset_wait -= added;
      } else {
        // Still the same note with only what came after the onset in the
        // window: the same note struck again.
        push(e, e->current, e->onset_before);
        e->current_samples -= e->onset_before;
        e->onset_pending = false;
      }
    } else if (onset && value != TONE_NONE && e->current_samples - samples >= e->min_samples) {
      // The window still holds mostly what came before, so that a louder
      // other note reads as this one for a few windows yet. Both runs have
      // to last min_ms too; a strike sooner than that belongs to the run.
      e->onset_pending = true;
      e->onset_before = e->current_samples - samples;
      e->onset_wait = TONE_PITCH_WINDOW - TONE_PITCH_HOP;
      if (e->min_samples > samples && e->min_samples - samples > e->onset_wait) {
        e->onset_wait = e->min_samples - samples;
      }
    }
    return;
  }
  if (e->candidate_samples > 0 && value == e->candidate) {
    e->candidate_samples += samples;
  } else {
    // What the last candidate had stays in the run.
    e->current_samples += e->candidate_samples;
    e->candidate = value;
    e->candidate_samples = samples;
  }
  if (e->candidate_samples >= e->min_samples) {
    // An onset still waiting was another value's.
    e->onset_pending = false;
    push(e, e->current, e->current_samples);
    e->current = e->candidate;
    e->current_samples = e->candidate_samples;
    e->candidate_samples = 0;
  }
}

bool
ToneEvents_pop(ToneEvents *e, ToneEvent *out)
{
  if (e->count == 0) return false;
  *out = e->queue[e->head];
  e->head = (e->head + 1) % TONE_EVENTS_MAX;
  e->count--;
  return true;
}

ToneEvent
ToneEvents_current(const ToneEvents *e)
{
  // A candidate shorter than min_ms belongs to the run until it lasts.
  uint64_t samples = (uint64_t)e->current_samples + e->candidate_samples;
  ToneEvent run = { .value = e->current, .ms = (uint32_t)(samples * 1000 / (uint64_t)e->rate) };
  return run;
}

// ---- watching frequencies (Goertzel) ---------------------------------------

#define PI_F 3.14159265f
// The window is 8 to 64ms, long enough for the bins to be half the smallest
// gap between two frequencies.
#define MIN_WINDOW_MS 8
#define MAX_WINDOW_MS 64
#define SINGLE_WINDOW_MS 32
// The noise references sit 3 bins below the lowest and above the highest.
#define NOISE_BINS 3
#define NOISE_MIN_HZ 50
// A tone needs at least this amplitude (of the 16-bit samples) to count, so
// that silence with no noise to compare is not a tone.
#define MIN_AMPLITUDE 30.0f
// Above TONE_HIGH_HZ a room is quieter, and what a small speaker makes and a
// microphone hears is fainter: on the device, 19kHz from 30cm was only just
// above MIN_AMPLITUDE while 30dB above the noise. The noise of a quiet
// room peaked 23dB above its mean, never for two windows in a row.
#define HIGH_MIN_AMPLITUDE 10.0f

int
ToneGoertzel_init(ToneGoertzel *g, int rate, const int *freqs, const int *group_sizes, int groups)
{
  if (rate <= 0 || groups < 1 || groups > TONE_MAX_GROUPS) return -1;
  memset(g, 0, sizeof(*g));
  int count = 0;
  for (int i = 0; i < groups; i++) {
    if (group_sizes[i] < 1) return -1;
    g->group_start[i] = count;
    count += group_sizes[i];
    if (count > TONE_MAX_FREQS) return -1;
  }
  g->group_start[groups] = count;
  int lo = rate, hi = 0;
  for (int i = 0; i < count; i++) {
    if (freqs[i] < 100 || freqs[i] * 20 > rate * 9) return -1; // up to 0.45 of the rate
    if (freqs[i] < lo) lo = freqs[i];
    if (freqs[i] > hi) hi = freqs[i];
  }
  int gap = 0;
  for (int i = 0; i < count; i++) {
    for (int j = i + 1; j < count; j++) {
      int d = freqs[i] > freqs[j] ? freqs[i] - freqs[j] : freqs[j] - freqs[i];
      if (d == 0) return -1;
      if (gap == 0 || d < gap) gap = d;
    }
  }
  int window = gap ? (2 * rate + gap - 1) / gap : rate * SINGLE_WINDOW_MS / 1000;
  // Long enough also for the noise reference below the lowest frequency to
  // stay above NOISE_MIN_HZ, apart from it.
  int apart = (NOISE_BINS * rate + (lo - NOISE_MIN_HZ) - 1) / (lo - NOISE_MIN_HZ);
  if (window < apart) window = apart;
  if (window < rate * MIN_WINDOW_MS / 1000) window = rate * MIN_WINDOW_MS / 1000;
  if (window > rate * MAX_WINDOW_MS / 1000) window = rate * MAX_WINDOW_MS / 1000;
  float bin = (float)rate / (float)window;
  float noise_lo = (float)lo - NOISE_BINS * bin;
  float noise_hi = (float)hi + NOISE_BINS * bin;
  if (noise_lo < (float)NOISE_MIN_HZ) noise_lo = (float)NOISE_MIN_HZ;
  if (noise_hi > (float)rate / 2.0f - bin) noise_hi = (float)rate / 2.0f - bin;

  g->rate = rate;
  g->window = window;
  g->count = count;
  g->groups = groups;
  for (int i = 0; i < count; i++) {
    float a = (freqs[i] > TONE_HIGH_HZ ? HIGH_MIN_AMPLITUDE : MIN_AMPLITUDE) * (float)window / 2.0f;
    g->min_power[i] = a * a;
    g->coeff[i] = 2.0f * cosf(2.0f * PI_F * (float)freqs[i] / (float)rate);
    // 0 when the second harmonic is past what the rate can hold, or is
    // itself watched (within a bin), when it is a signal and not a voice.
    g->harmonic[i] = freqs[i] * 40 < rate * 9 ? 2.0f * cosf(4.0f * PI_F * (float)freqs[i] / (float)rate) : 0.0f;
    for (int j = 0; j < count; j++) {
      if (j != i && fabsf((float)(freqs[j] - 2 * freqs[i])) < bin) g->harmonic[i] = 0.0f;
    }
  }
  g->coeff[count] = 2.0f * cosf(2.0f * PI_F * noise_lo / (float)rate);
  g->coeff[count + 1] = 2.0f * cosf(2.0f * PI_F * noise_hi / (float)rate);
  g->noise_factor = 8.0f;
  g->second_factor = 4.0f;
  return 0;
}

static float
goertzel(float c, const int16_t *x, int window)
{
  float s1 = 0.0f, s2 = 0.0f;
  for (int i = 0; i < window; i++) {
    float s = (float)x[i] + c * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

int32_t
ToneGoertzel_judge(ToneGoertzel *g, const int16_t *x)
{
  int n = g->count + 2;
  for (int k = 0; k < n; k++) {
    g->power[k] = goertzel(g->coeff[k], x, g->window);
  }
  float noise = (g->power[g->count] + g->power[g->count + 1]) / 2.0f;
  int32_t value = 0;
  for (int gi = 0; gi < g->groups; gi++) {
    int best = -1;
    float best_p = 0.0f, second_p = 0.0f;
    for (int i = g->group_start[gi]; i < g->group_start[gi + 1]; i++) {
      float p = g->power[i];
      if (best < 0 || p > best_p) {
        second_p = best_p;
        best_p = p;
        best = i;
      } else if (p > second_p) {
        second_p = p;
      }
    }
    if (best_p < g->min_power[best] || best_p < g->noise_factor * noise || best_p < g->second_factor * second_p) {
      return TONE_NONE;
    }
    // A voice's second harmonic is often stronger than its fundamental. A
    // tone's is weaker, even from a small speaker that distorts it.
    if (g->harmonic[best] != 0.0f && goertzel(g->harmonic[best], x, g->window) > best_p) {
      return TONE_NONE;
    }
    value |= (int32_t)(best - g->group_start[gi]) << (TONE_GROUP_BITS * gi);
  }
  return value;
}

int
ToneGoertzel_levels(const ToneGoertzel *g, int *tenths_db)
{
  float noise = (g->power[g->count] + g->power[g->count + 1]) / 2.0f;
  if (noise < 1.0f) noise = 1.0f;
  for (int i = 0; i < g->count; i++) {
    float p = g->power[i] < 1.0f ? 1.0f : g->power[i];
    tenths_db[i] = (int)lroundf(100.0f * log10f(p / noise));
  }
  return g->count;
}

// ---- hearing the pitch (YIN) -----------------------------------------------

#define YIN_THRESHOLD 0.15f
// Quieter than this RMS (of the 16-bit samples) is no note. A note that is
// already heard goes on down to HOLD_RMS while it reads the same, since a
// struck note (a piano, from a phone) fades long before it is let go.
#define MIN_RMS 150.0f
#define HOLD_RMS 50.0f
// A hop this many times louder than the last is a new note (6dB).
#define ONSET_RATIO 4.0f
// Periods up to this many samples are checked for a dip that falls between
// samples (see TonePitch_judge), with this looser threshold.
#define SHORT_PERIOD 16
#define SHORT_PERIOD_THRESHOLD 0.35f
// A short period is measured again at the dip of many periods, this far
// out at least, where an error between samples counts for less.
#define REFINE_SPAN 64
#define MIN_COMPARED 256
// The period is taken to be twice what was found when the dips at the odd
// multiples (of up to OCTAVE_MULTIPLES) are this deep on average, and those
// at the even ones less than OCTAVE_RATIO times as deep.
#define OCTAVE_MIN_DIP 0.03f
#define OCTAVE_RATIO 0.5f
#define OCTAVE_MULTIPLES 8

static float
midi_hz(int n)
{
  return 440.0f * powf(2.0f, (float)(n - 69) / 12.0f);
}

// The samples that the difference function compares at each lag: twice the
// longest period, which is enough for YIN, rather than all of the window,
// so that a window takes a third of the time or less.
static int
compared(int tau_max)
{
  int w = 2 * tau_max;
  if (w < MIN_COMPARED) w = MIN_COMPARED;
  if (w > TONE_PITCH_WINDOW - tau_max - 1) w = TONE_PITCH_WINDOW - tau_max - 1;
  return w;
}

// The newest samples of the window that the difference function reads.
static int
span(int tau_max)
{
  return compared(tau_max) + tau_max + 1;
}

int
TonePitch_diff_size(int rate, int lo)
{
  if (rate <= 0 || lo < 36 || lo > 108) return -1;
  int tau_max = (int)ceilf((float)rate / midi_hz(lo)) + 1;
  if (tau_max < REFINE_SPAN) tau_max = REFINE_SPAN;
  if (tau_max * 2 > TONE_PITCH_WINDOW) return -1;
  // d, then the samples as floats.
  return tau_max + 2 + span(tau_max);
}

int
TonePitch_init(TonePitch *p, int rate, int lo, int hi, int cents, float *diff, int diff_size)
{
  int need = TonePitch_diff_size(rate, lo);
  if (need < 0 || hi < lo || hi > 108 || cents < 1 || cents > 50 || diff_size < need) return -1;
  memset(p, 0, sizeof(*p));
  p->rate = rate;
  p->lo = lo;
  p->hi = hi;
  p->cents = cents;
  // At least REFINE_SPAN, also for a range of high notes only, since the
  // first dip of those that falls on a sample can be several periods out.
  p->tau_max = (int)ceilf((float)rate / midi_hz(lo)) + 1;
  if (p->tau_max < REFINE_SPAN) p->tau_max = REFINE_SPAN;
  // Periods are looked for up to the highest note of all, not only of the
  // range, so that a note above the range is not read as the one an octave
  // or more below, at its second dip; it is left out at the end.
  p->tau_min = (int)floorf((float)rate / midi_hz(108)) - 1;
  if (p->tau_min < 2) p->tau_min = 2;
  p->diff = diff;
  p->last_note = TONE_NONE;
  return 0;
}

// The period at the dip of d around tau, between samples (parabolic).
static float
dip(const float *d, int tau)
{
  float a = d[tau - 1], b = d[tau], c = d[tau + 1];
  float denom = a + c - 2.0f * b;
  return (float)tau + (denom != 0.0f ? 0.5f * (a - c) / denom : 0.0f);
}

// The value of d at that dip, between samples.
static float
depth(const float *d, int tau)
{
  float a = d[tau - 1], b = d[tau], c = d[tau + 1];
  float denom = a + c - 2.0f * b;
  if (denom <= 0.0f) return b;
  float v = b - (a - c) * (a - c) / (8.0f * denom);
  return v < 0.0f ? 0.0f : v;
}

int32_t
TonePitch_judge(TonePitch *p, const int16_t *x, bool *onset)
{
  // The hop's loudness, against the last hop's, tells a note struck again.
  float hop_energy = 0.0f;
  for (int i = TONE_PITCH_WINDOW - TONE_PITCH_HOP; i < TONE_PITCH_WINDOW; i++) {
    hop_energy += (float)x[i] * (float)x[i];
  }
  hop_energy /= TONE_PITCH_HOP;
  *onset = p->last_hop_energy > 0.0f && hop_energy >= ONSET_RATIO * p->last_hop_energy &&
           hop_energy >= MIN_RMS * MIN_RMS;
  p->last_hop_energy = hop_energy;

  float energy = 0.0f;
  for (int i = 0; i < TONE_PITCH_WINDOW; i++) {
    energy += (float)x[i] * (float)x[i];
  }
  p->last_hz = 0.0f;
  p->last_confidence = 0;
  p->last_rms = sqrtf(energy / TONE_PITCH_WINDOW);
  int32_t held = p->last_note;
  p->last_note = TONE_NONE;
  bool quiet = p->last_rms < MIN_RMS;
  if (p->last_rms < HOLD_RMS || (quiet && held == TONE_NONE)) return TONE_NONE;

  // The difference function and its cumulative mean normalized form, on
  // the newest samples, converted once.
  int w = compared(p->tau_max);
  int count = span(p->tau_max);
  float *d = p->diff;
  float *xf = p->diff + p->tau_max + 2;
  const int16_t *newest = x + TONE_PITCH_WINDOW - count;
  for (int i = 0; i < count; i++) xf[i] = (float)newest[i];
  d[0] = 1.0f;
  float running = 0.0f;
  for (int tau = 1; tau <= p->tau_max + 1; tau++) {
    float sum = 0.0f;
    const float *later = xf + tau;
    for (int j = 0; j < w; j++) {
      float delta = xf[j] - later[j];
      sum += delta * delta;
    }
    running += sum;
    d[tau] = running > 0.0f ? sum * (float)tau / running : 1.0f;
  }

  int tau = -1;
  for (int t = p->tau_min; t <= p->tau_max; t++) {
    if (d[t] < YIN_THRESHOLD) {
      while (t + 1 <= p->tau_max && d[t + 1] < d[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) return TONE_NONE;
  // A high note spans few samples, so that no sample may fall on its period,
  // and the first dip comes at twice or three times it. Take the shorter
  // period where its dip is nearly as deep.
  for (int k = 4; k >= 2; k--) {
    int t = (tau + k / 2) / k;
    if (t > SHORT_PERIOD || t - 1 < p->tau_min) continue;
    int best = t - 1;
    for (int u = t; u <= t + 1; u++) {
      if (d[u] < d[best]) best = u;
    }
    if (d[best] < SHORT_PERIOD_THRESHOLD) {
      tau = best;
      break;
    }
  }

  float period = dip(d, tau);
  int confidence = (int)lroundf((1.0f - d[tau]) * 100.0f);
  if (tau <= SHORT_PERIOD) {
    // Twice as many periods each time, so that the period known so far
    // lands within a sample of the next dip.
    for (int k = 2; (float)k * period + 1.0f < (float)p->tau_max; k *= 2) {
      int at = (int)lroundf((float)k * period);
      int best = at;
      for (int u = at - 1; u <= at + 1; u++) {
        if (d[u] < d[best]) best = u;
      }
      period = dip(d, best) / (float)k;
    }
  }
  // A note whose fundamental is much weaker than its second harmonic (a
  // small speaker, or a fading note) dips at half its period first, and at
  // the odd multiples of that half much less deeply than at the even ones.
  // A note an octave higher dips about as deep at all of them. The depths
  // are taken between samples, since the dip at the nearest sample is
  // shallower the further the period is from it. Not for a period of a few
  // samples, where that is not exact enough to tell the two apart (a pure
  // tone in tune within the cents could read an octave low); the notes
  // played with a weak fundamental are lower than those.
  if (tau > SHORT_PERIOD && 2.0f * period + 1.0f < (float)p->tau_max) {
    float odd = 0.0f, even = 0.0f;
    int odds = 0, evens = 0;
    for (int k = 1; k <= OCTAVE_MULTIPLES && (float)k * period + 1.0f < (float)p->tau_max; k++) {
      int at = (int)lroundf((float)k * period);
      int best = at;
      for (int u = at - 1; u <= at + 1; u++) {
        if (u >= 1 && d[u] < d[best]) best = u;
      }
      if (k % 2) {
        odd += depth(d, best);
        odds++;
      } else {
        even += depth(d, best);
        evens++;
      }
    }
    odd /= (float)odds;
    even /= (float)evens;
    if (odd > OCTAVE_MIN_DIP && even < OCTAVE_RATIO * odd) period *= 2.0f;
  }
  float hz = (float)p->rate / period;
  p->last_hz = hz;
  p->last_confidence = confidence < 0 ? 0 : (confidence > 100 ? 100 : confidence);

  float note = 69.0f + 12.0f * log2f(hz / 440.0f);
  int n = (int)lroundf(note);
  if (n < p->lo || n > p->hi) return TONE_NONE;
  if (fabsf(note - (float)n) * 100.0f > (float)p->cents) return TONE_NONE;
  if (quiet && n != held) return TONE_NONE;
  p->last_note = n;
  return n;
}
