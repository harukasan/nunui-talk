#include "mic_filter.h"

void
MicFilter_init(MicFilter *f, float gain)
{
  f->gain = gain;
  f->dc = 0.0f;
  f->dc_ready = false;
  MicDecimator_init(&f->decimator);
}

void
MicFilter_change_rate(MicFilter *f)
{
  MicDecimator_init(&f->decimator);
}

static int16_t
clip(float y)
{
  if (y > 32767.0f) return 32767;
  if (y < -32768.0f) return -32768;
  return (int16_t)y;
}

// Follows the DC offset with a slow average (about 130ms at both rates),
// takes it away, and multiplies by the factor. The MSM261DDB020 gives an
// offset of about 1200.
static void
remove_dc(MicFilter *f, int16_t *samples, size_t count, float weight, float factor)
{
  if (!f->dc_ready && count > 0) {
    f->dc = (float)samples[0];
    f->dc_ready = true;
  }
  float dc = f->dc;
  for (size_t i = 0; i < count; i++) {
    float x = (float)samples[i];
    dc += (x - dc) * weight;
    samples[i] = clip((x - dc) * factor);
  }
  f->dc = dc;
}

size_t
MicFilter_process(MicFilter *f, int16_t *samples, size_t count, bool high,
                  void (*listen)(const int16_t *samples, size_t count))
{
  // Speech at a normal distance is only a few hundred, which the live
  // transcription often mishears, so the recording needs the gain.
  if (!high) {
    remove_dc(f, samples, count, 1.0f / 2048.0f, f->gain);
    listen(samples, count);
    return count;
  }
  remove_dc(f, samples, count, 1.0f / (2048.0f * MIC_DECIMATOR_FACTOR), 1.0f);
  listen(samples, count);
  count = MicDecimator_process(&f->decimator, samples, count, samples);
  for (size_t i = 0; i < count; i++) samples[i] = clip((float)samples[i] * f->gain);
  return count;
}
