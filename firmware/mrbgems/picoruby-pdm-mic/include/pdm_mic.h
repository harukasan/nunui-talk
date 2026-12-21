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

// Measures the power of up to 12 frequencies (Hz, below half the rate) over
// each 100ms block, or stops with count 0. Returns 0, or a negative value when
// the microphone is not running or a frequency is out of range.
int PDMMic_probe(const uint32_t *freqs, int count);

// Copies the power of the last block in tenths of a dB (relative to a sample
// of 1) and the block's sequence number. Returns the number of values.
int PDMMic_probe_levels(int32_t *decibels, int max, uint32_t *seq);

void PDMMic_stop(void);

#ifdef __cplusplus
}
#endif

#endif /* PDM_MIC_DEFINED_H_ */
