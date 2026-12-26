#ifndef MIC_FILTER_DEFINED_H_
#define MIC_FILTER_DEFINED_H_

// What the microphone's samples go through on their way to ToneListener and
// to the recording: the DC offset is taken away, and at the higher rate the
// recording gets every third sample. Does not depend on ESP-IDF, so that the
// host tests (rake test:c) build it.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "mic_decimator.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  float gain;
  float dc;
  bool dc_ready;
  MicDecimator decimator;
} MicFilter;

void MicFilter_init(MicFilter *f, float gain);
// Call it when the microphone's rate changes. The offset stays.
void MicFilter_change_rate(MicFilter *f);
// Turns count samples, read at PDM_MIC_BASE_RATE or, with high, at
// PDM_MIC_HIGH_RATE, into those of the recording, in place, and returns how
// many there are. Gives listen the samples for ToneListener: with the gain,
// or with high, at the higher rate and without the gain, which would clip a
// tone under loud music.
size_t MicFilter_process(MicFilter *f, int16_t *samples, size_t count, bool high,
                         void (*listen)(const int16_t *samples, size_t count));

#ifdef __cplusplus
}
#endif

#endif /* MIC_FILTER_DEFINED_H_ */
