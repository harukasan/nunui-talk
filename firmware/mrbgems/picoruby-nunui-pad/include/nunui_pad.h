#ifndef NUNUI_PAD_DEFINED_H_
#define NUNUI_PAD_DEFINED_H_

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// The palm pads (G1 left, G2 right) are touch electrodes, and their voltage
// tells what the hand holds. The same pins do both, so a voltage reading pauses
// the touch scanning for a moment. The ADC1 unit belongs to this module, so the
// ADC class of picoruby-adc cannot be used on the same boot.

typedef enum {
  PAD_PULL_NONE = 0,
  PAD_PULL_UP = 1,
  PAD_PULL_DOWN = 2,
} pad_pull_t;

// Starts touch scanning on the pins in `pin_mask` (bit n for GPIO n).
// Returns 0 on success, or a negative value on error.
int Pad_touch_start(uint32_t pin_mask);

void Pad_touch_stop(void);

// Stores the smoothed touch value of `pin`. It grows when the pad is touched.
// Returns 0 on success, or a negative value if the pin is not being scanned.
int Pad_touch_read(int pin, uint32_t *value);

// Reads the voltage of `pin` in mV with the given pull, averaging 8 samples.
// Returns the voltage, or a negative value on error.
int Pad_read_mv(int pin, pad_pull_t pull);

// Takes `pin` out of the touch scanning while it is used for something else,
// such as powering the lightstick on G2, and puts it back when `blocked` is false.
void Pad_block_touch(int pin, bool blocked);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_PAD_DEFINED_H_ */
