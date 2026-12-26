#include <math.h>
#include <string.h>

#include "mic_decimator.h"

#define PI_F 3.14159265f

// A sinc cut off at 8kHz (1/6 of 48kHz) under a Hamming window: -0.7dB at
// 7.5kHz, the top of the wake word's features, and below -50dB from 9kHz.
void
MicDecimator_init(MicDecimator *d)
{
  memset(d, 0, sizeof(*d));
  float sum = 0.0f;
  for (int i = 0; i < MIC_DECIMATOR_TAPS / 2; i++) {
    float t = (float)i - (MIC_DECIMATOR_TAPS - 1) / 2.0f; // never 0, as the taps are even
    float x = PI_F * t / MIC_DECIMATOR_FACTOR;
    float window = 0.54f - 0.46f * cosf(2.0f * PI_F * (float)i / (MIC_DECIMATOR_TAPS - 1));
    d->taps[i] = sinf(x) / x * window;
    sum += 2.0f * d->taps[i];
  }
  for (int i = 0; i < MIC_DECIMATOR_TAPS / 2; i++) d->taps[i] /= sum;
}

size_t
MicDecimator_process(MicDecimator *d, const int16_t *in, size_t count, int16_t *out)
{
  size_t written = 0;
  for (size_t n = 0; n < count; n++) {
    float x = (float)in[n];
    d->delay[d->pos] = x;
    d->delay[d->pos + MIC_DECIMATOR_TAPS] = x;
    d->pos = (d->pos + 1) % MIC_DECIMATOR_TAPS;
    if (++d->phase < MIC_DECIMATOR_FACTOR) continue;
    d->phase = 0;
    const float *oldest = &d->delay[d->pos];
    const float *newest = oldest + MIC_DECIMATOR_TAPS - 1;
    float y = 0.0f;
    for (int i = 0; i < MIC_DECIMATOR_TAPS / 2; i++) y += d->taps[i] * (oldest[i] + newest[-i]);
    if (y > 32767.0f) y = 32767.0f;
    if (y < -32768.0f) y = -32768.0f;
    out[written++] = (int16_t)lrintf(y);
  }
  return written;
}
