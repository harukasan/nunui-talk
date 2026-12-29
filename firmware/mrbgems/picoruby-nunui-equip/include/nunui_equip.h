#ifndef NUNUI_EQUIP_DEFINED_H_
#define NUNUI_EQUIP_DEFINED_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// LINE_R, the hand with the lightstick, driven through the SN74LVC4245A. While it is on,
// LINE_R idles at 5V to charge the lightstick's 100uF, and WS281x frames are
// sent as short Low pulses. G2 (through R5 4.7k) watches LINE_R for a short.

typedef enum {
  EQUIP_OFF = 0,
  EQUIP_ON = 1,
  EQUIP_SHORT = 2,
} equip_state_t;

// Takes the data pin for RMT and the OE# pin, with LINE_R left off.
// Returns 0 on success, or a negative value on error.
int Equip_init(int data_pin, int oe_n_pin, int sense_pin);

// Powers LINE_R with a soft start and checks it for a short within a few ms.
// After a short, it refuses to start again for a while.
equip_state_t Equip_start(void);

// Sends one frame of `count` LEDs from RGB bytes, scaled by the brightness limit.
// Returns the state, which turns EQUIP_SHORT when the monitor has cut LINE_R.
equip_state_t Equip_show(const uint8_t *rgb, size_t count);

// Turns LINE_R off: data Low first, then OE# High. With release_touch, the
// touch may scan the pad again; without, it is kept off the pad, also when
// LINE_R was not on, so that the pad reads as the lightstick leaves it.
void Equip_stop(bool release_touch);

equip_state_t Equip_state(void);

// 0 to 255. The default is about 30%.
void Equip_set_max_brightness(uint8_t level);

// The last voltage of the sense pin in mV seen by the start check or the monitor.
int Equip_sense_mv(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_EQUIP_DEFINED_H_ */
