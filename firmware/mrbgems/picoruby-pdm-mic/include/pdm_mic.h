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

void PDMMic_stop(void);

#ifdef __cplusplus
}
#endif

#endif /* PDM_MIC_DEFINED_H_ */
