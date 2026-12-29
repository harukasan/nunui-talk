#ifndef TONE_LISTENER_DEFINED_H_
#define TONE_LISTENER_DEFINED_H_

// Listens to the microphone's samples for tones or the pitch of a note, and
// keeps the events (ToneListener in nui/device.rb). The microphone's reader
// task hands the samples over with ToneListener_feed, and a task of its own,
// of a lower priority, works on them, so that the reader never falls behind.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Errors of the start functions.
#define TONE_LISTENER_BAD_ARGUMENTS (-1)
#define TONE_LISTENER_NO_MICROPHONE (-2)
#define TONE_LISTENER_NO_MEMORY (-3)
#define TONE_LISTENER_NO_RATE (-4) // the microphone did not change its rate

// Watches the frequencies, given group by group (see ToneGoertzel_init).
// Stops what it listened for before. Reads the microphone at 48kHz until it
// stops if one of them is above 7kHz. Returns 0 or an error.
int ToneListener_watch(const int *freqs, const int *group_sizes, int groups, int min_ms);
// Hears the pitch of notes from MIDI lo to hi.
int ToneListener_pitch(int lo, int hi, int min_ms, int cents);
// The next event. TONE_NONE (tone_core.h) as the value while nothing was heard.
bool ToneListener_poll(int32_t *value, uint32_t *ms);
// The value heard now, and how long it has lasted so far, in the values of
// ToneListener_poll, before it becomes an event. false when stopped.
bool ToneListener_current(int32_t *value, uint32_t *ms);
// While watching: how far each frequency stands above the noise, in tenths of
// a dB. While hearing the pitch: the Hz (in tenths) and the confidence (0 to
// 100) of the last window. Returns the count written, 0 when stopped.
int ToneListener_levels(int *out, int max);
// Events dropped from the full queue, samples lost because the work fell
// behind, and the longest that one window took, in µs, since the start.
void ToneListener_stats(uint32_t *dropped, uint32_t *lost, uint32_t *took_us);
void ToneListener_stop(void);

// Called by the microphone's reader task with every chunk, at the rate that
// the microphone is read at.
void ToneListener_feed(const int16_t *samples, size_t count);

#ifdef __cplusplus
}
#endif

#endif /* TONE_LISTENER_DEFINED_H_ */
