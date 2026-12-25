#ifndef PDM_MIC_DEFINED_H_
#define PDM_MIC_DEFINED_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Starts recording 16-bit mono PCM into a ring buffer of `buffer_bytes`.
// The DC offset is removed and the samples are multiplied by `gain`, clipped
// to 16 bits. Returns 0 on success, or a negative value on error.
int PDMMic_start(int clk_pin, int data_pin, uint32_t rate, size_t buffer_bytes, int gain);

// Copies up to `max` bytes of recorded PCM into `buf` without blocking.
// Returns the number of bytes copied.
size_t PDMMic_read(uint8_t *buf, size_t max);

// Drops what was recorded so far without copying it. Returns the bytes dropped.
size_t PDMMic_clear(void);

// Returns whether samples were dropped because the ring buffer was full, and clears the flag.
bool PDMMic_overflowed(void);

// The sample rate while recording, or 0.
uint32_t PDMMic_rate(void);
float PDMMic_gain(void);

// While recording at PDM_MIC_BASE_RATE, the microphone can be read at
// PDM_MIC_HIGH_RATE, for ToneListener to hear tones above 8kHz. The recording
// and the wake word go on at the base rate, with a gap of about 50ms at the
// change. rate is that or the one of the recording. With wait, returns whether
// it has changed, and otherwise whether it was asked for. A change that fails
// leaves the rate as it was.
#define PDM_MIC_BASE_RATE 16000
#define PDM_MIC_HIGH_RATE 48000
bool PDMMic_capture_at(uint32_t rate, bool wait);

void PDMMic_stop(void);

#ifdef __cplusplus
}
#endif

#endif /* PDM_MIC_DEFINED_H_ */
