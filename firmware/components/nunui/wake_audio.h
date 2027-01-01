#ifndef WAKE_AUDIO_DEFINED_H_
#define WAKE_AUDIO_DEFINED_H_

// The last sound that the wake word model listened to. Once the word is heard
// it is held, so that the nui can send the voice that called it. Does not
// depend on ESP-IDF, so that the host tests (rake test:c) build it. The caller
// locks it.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  int16_t *buf; // NULL keeps nothing
  size_t capacity;
  size_t next;  // where the next sample goes, and the oldest one when full
  size_t count;
  bool held;
} WakeAudio;

void WakeAudio_init(WakeAudio *a, int16_t *buf, size_t capacity);
// Keeps the samples in place of the oldest, unless it is held.
void WakeAudio_add(WakeAudio *a, const int16_t *samples, size_t count);
void WakeAudio_hold(WakeAudio *a);
// Forgets the sound, and keeps what comes next.
void WakeAudio_clear(WakeAudio *a);
// How many samples are held and not taken yet. 0 when it is not held.
size_t WakeAudio_left(const WakeAudio *a);
// Takes up to `max` of them, the oldest first. Returns how many.
size_t WakeAudio_take(WakeAudio *a, int16_t *out, size_t max);

#ifdef __cplusplus
}
#endif

#endif /* WAKE_AUDIO_DEFINED_H_ */
