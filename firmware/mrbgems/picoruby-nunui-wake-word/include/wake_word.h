#ifndef NUNUI_WAKE_WORD_H_
#define NUNUI_WAKE_WORD_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Wake word detection with microWakeWord streaming models (TFLite Micro).
// The PDM microphone's reader task feeds it the 16kHz samples, which are turned
// into 40 log mel features every 10ms, and each model runs once it has as many
// new features as its input takes (3, that is every 30ms, for the published
// models).
//
// Slot WAKE_WORD_SLOT_WORD holds the wake word. Slot WAKE_WORD_SLOT_VAD may hold
// microWakeWord's voice activity model: then the word counts only while it
// also hears a voice, which cuts false accepts from music and noise.
#define WAKE_WORD_SLOT_WORD 0
#define WAKE_WORD_SLOT_VAD 1
#define WAKE_WORD_SLOTS 2

// Errors returned by WakeWord_load.
#define WAKE_WORD_ERR_ARGUMENT (-1)
#define WAKE_WORD_ERR_NOT_A_MODEL (-2)
#define WAKE_WORD_ERR_NO_MEMORY (-3)
#define WAKE_WORD_ERR_ALLOCATE (-4)
#define WAKE_WORD_ERR_SHAPE (-5)
#define WAKE_WORD_ERR_FRONTEND (-6)

// Loads a model into a slot, replacing what was there. The model bytes (a
// .tflite file) are copied. arena_bytes is the tensor arena, tensor_arena_size
// in the model's manifest. cutoff is the probability (0-255) that the average
// of the last `window` outputs must reach. Returns 0, or a WAKE_WORD_ERR_*.
int WakeWord_load(int slot, const uint8_t *model, size_t model_bytes, size_t arena_bytes, uint8_t cutoff, int window);

// Frees the model in the slot. Without a model in WAKE_WORD_SLOT_WORD nothing runs.
void WakeWord_unload(int slot);

// Pauses or resumes the inference, keeping the models loaded. While paused,
// the samples are dropped, which saves the CPU time.
void WakeWord_set_enabled(bool enabled);
bool WakeWord_enabled(void);

// The number of times the word was heard since the last call, and clears it.
int WakeWord_take_detections(void);

// The highest averaged probability (0-255) of the slot since the last call,
// and clears it. For tuning the cutoff.
int WakeWord_take_peak(int slot);

// The sound up to where the word was heard (1s, 16kHz), which is kept until
// WakeWord_reset or the next time that WakeWord_set_enabled resumes. How many
// bytes are left to take, and takes up to max_samples of them, the oldest
// first. Returns how many samples.
size_t WakeWord_audio_bytes(void);
size_t WakeWord_take_audio(int16_t *out, size_t max_samples);

// Forgets the recent outputs, the sound of the word and the detections not yet
// taken, such as those heard while the nui itself was speaking.
void WakeWord_reset(void);

// Inference statistics since the last call, and clears them: the number of
// model runs, and the average and the longest time of one, in microseconds.
void WakeWord_take_stats(uint32_t *runs, uint32_t *average_us, uint32_t *max_us);

// Called by the microphone's reader task with each block of samples.
void WakeWord_feed(const int16_t *samples, size_t count);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_WAKE_WORD_H_ */
