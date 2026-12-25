#ifndef MIC_DECIMATOR_DEFINED_H_
#define MIC_DECIMATOR_DEFINED_H_

// Takes every third sample of the microphone at 48kHz, for what needs 16kHz
// (the wake word and the talk), after a low-pass filter, so that what is above
// 8kHz does not fold into the speech: a tone of 19kHz would come out at 3kHz.
// Does not depend on ESP-IDF, so that the host tests (rake test:c) build it.

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MIC_DECIMATOR_FACTOR 3
#define MIC_DECIMATOR_TAPS 96

typedef struct {
  float taps[MIC_DECIMATOR_TAPS / 2];   // the first half; the filter is symmetric
  float delay[MIC_DECIMATOR_TAPS * 2];  // the last samples, twice, so that they are in a row from pos
  int pos;
  int phase;
} MicDecimator;

void MicDecimator_init(MicDecimator *d);
// Returns the samples written, a third of count. The rest is kept for the next
// call, so count can be any number. out can be in.
size_t MicDecimator_process(MicDecimator *d, const int16_t *in, size_t count, int16_t *out);

#ifdef __cplusplus
}
#endif

#endif /* MIC_DECIMATOR_DEFINED_H_ */
