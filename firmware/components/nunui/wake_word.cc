// Wake word detection with microWakeWord streaming models on TFLite Micro.
// See mrbgems/picoruby-nunui-wake-word/include/wake_word.h for the interface.
//
// The microphone's reader task (pdm_mic.c, on core 1) calls WakeWord_feed with
// each block of samples. The frontend turns them into 40 log mel features every
// 10ms, the same features that microWakeWord trains on, and each model runs
// once it has collected as many new feature rows as its input takes. The
// models are streaming: they keep their state in resource variables between
// runs, so each run sees only the newest rows.
#include <new>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "tensorflow/lite/experimental/microfrontend/lib/frontend.h"
#include "tensorflow/lite/experimental/microfrontend/lib/frontend_util.h"
#include "tensorflow/lite/experimental/microfrontend/lib/window.h"
#include "tensorflow/lite/micro/micro_allocator.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"
#include "tensorflow/lite/micro/micro_resource_variable.h"
#include "tensorflow/lite/micro/schema/schema_generated.h"

#include "wake_audio.h"
#include "wake_word.h"

namespace {

const char *TAG = "wake_word";
// The longest the reader waits for the lock before it drops a block.
const int kFeedWaitMs = 50;

constexpr int kSampleRate = 16000;
// The feature settings of microWakeWord (and of TFLM's micro_speech): 30ms
// windows every 10ms, 40 mel channels from 125Hz to 7.5kHz, noise reduction,
// PCAN gain control and log scale with the frontend's usual constants. A model
// trained with other settings does not work here.
constexpr int kFeatures = 40;
constexpr int kWindowMs = 30;
constexpr int kStepMs = 10;
// The frontend's uint16 output becomes the float features of training when
// multiplied by this (10/256), and then is quantized with the input tensor's
// scale and zero point.
constexpr float kFeatureScale = 0.0390625f;
// The published models declare 2 to 5 variables.
constexpr int kResourceVariables = 20;
// The manifests' tensor_arena_size was measured with ESPHome's older TFLM.
// esp-tflite-micro 1.4 needs a little more: okay_nabu failed 588 bytes short
// of its 26080.
constexpr size_t kArenaHeadroom = 4096;
constexpr int kMaxWindow = 16;
constexpr int kMaxStride = 8;
// After a detection, the word is not heard again for this many feature steps
// (1s), as the averaged probability stays high while the word ends.
constexpr int kCooldownSteps = 100;
// The VAD lets the word through if it heard a voice within this many feature
// steps (1s). Its average can dip below the cutoff just as the word's peaks,
// at the end of the word, which lost words in tests with loud speech.
constexpr int kVoiceHoldSteps = 100;
// The sound kept of the word, which takes about this long: 1s.
constexpr size_t kWakeAudioSamples = kSampleRate;

// The operators of the published microWakeWord models (MixConv streaming
// models and the VAD), and a few more that other microWakeWord architectures use.
using OpResolver = tflite::MicroMutableOpResolver<20>;

void
add_ops(OpResolver &r)
{
  r.AddCallOnce();
  r.AddVarHandle();
  r.AddReadVariable();
  r.AddAssignVariable();
  r.AddConv2D();
  r.AddDepthwiseConv2D();
  r.AddFullyConnected();
  r.AddLogistic();
  r.AddQuantize();
  r.AddReshape();
  r.AddSplitV();
  r.AddStridedSlice();
  r.AddConcatenation();
  r.AddMul();
  r.AddAdd();
  r.AddMean();
  r.AddAveragePool2D();
  r.AddMaxPool2D();
  r.AddPad();
}

struct Slot {
  bool loaded;
  uint8_t *model_bytes;
  uint8_t *arena;
  tflite::MicroAllocator *allocator;
  tflite::MicroResourceVariables *variables;
  // On the heap, not in the slot: the interpreter keeps pointers into itself,
  // so it must not move after it is constructed.
  tflite::MicroInterpreter *interpreter;
  TfLiteTensor *input;
  TfLiteTensor *output;
  float input_scale;
  int input_zero_point;
  int stride;  // feature rows in one input
  int pending; // rows collected for the next run
  uint8_t cutoff;
  int window;
  uint8_t outputs[kMaxWindow];
  int outputs_seen;
  int next_output;
  uint8_t average; // of the last `window` outputs
  uint8_t peak;
};

OpResolver resolver;
bool resolver_ready;
Slot slots[WAKE_WORD_SLOTS];
FrontendState frontend;
bool frontend_ready;
SemaphoreHandle_t lock;
volatile bool enabled = true;
volatile int detections;
int cooldown;
int voice_hold;
uint32_t runs;
uint64_t run_us_total;
uint32_t run_us_max;
WakeAudio wake_audio;

void
ensure_lock()
{
  // WakeWord_* are first called from the Ruby task, before the reader task
  // feeds anything, so creating it there does not race.
  if (!lock) lock = xSemaphoreCreateMutex();
}

void *
alloc_fast(size_t bytes)
{
  // Internal RAM runs the model faster. PSRAM if it does not fit, as Wi-Fi and
  // the DMA buffers need internal RAM too.
  void *p = heap_caps_aligned_alloc(16, bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (!p) p = heap_caps_aligned_alloc(16, bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  return p;
}

void
free_slot(Slot &s)
{
  if (s.interpreter) {
    s.interpreter->~MicroInterpreter();
    heap_caps_free(s.interpreter);
  }
  // The allocator and the variables live in the arena.
  heap_caps_free(s.arena);
  heap_caps_free(s.model_bytes);
  memset(&s, 0, sizeof(s));
}

void
clear_outputs(Slot &s)
{
  memset(s.outputs, 0, sizeof(s.outputs));
  s.outputs_seen = 0;
  s.next_output = 0;
  s.average = 0;
}

// Forgets what the model heard: the outputs and the model's own state. The
// streaming models keep the last second or so of features in variables, so
// without this the word heard just before a pause is heard again after it.
void
forget(Slot &s)
{
  clear_outputs(s);
  s.pending = 0;
  if (s.interpreter->Reset() != kTfLiteOk) ESP_LOGW(TAG, "reset failed");
}

bool
ensure_frontend()
{
  if (frontend_ready) return true;
  FrontendConfig config;
  config.window.size_ms = kWindowMs;
  config.window.step_size_ms = kStepMs;
  config.filterbank.num_channels = kFeatures;
  config.filterbank.lower_band_limit = 125.0f;
  config.filterbank.upper_band_limit = 7500.0f;
  config.filterbank.output_scale_shift = 7;
  config.noise_reduction.smoothing_bits = 10;
  config.noise_reduction.even_smoothing = 0.025f;
  config.noise_reduction.odd_smoothing = 0.06f;
  config.noise_reduction.min_signal_remaining = 0.05f;
  config.pcan_gain_control.enable_pcan = 1;
  config.pcan_gain_control.strength = 0.95f;
  config.pcan_gain_control.offset = 80.0f;
  config.pcan_gain_control.gain_bits = 21;
  config.log_scale.enable_log = 1;
  config.log_scale.scale_shift = 6;
  if (!FrontendPopulateState(&config, &frontend, kSampleRate)) return false;
  frontend_ready = true;
  return true;
}

bool
any_loaded()
{
  for (auto &s : slots) {
    if (s.loaded) return true;
  }
  return false;
}

// Adds one output to the slot's window and returns the new average.
uint8_t
push_output(Slot &s, uint8_t p)
{
  s.outputs[s.next_output] = p;
  s.next_output = (s.next_output + 1) % s.window;
  if (s.outputs_seen < s.window) s.outputs_seen++;
  if (s.outputs_seen < s.window) {
    // Not enough outputs yet, as just after loading or a detection.
    s.average = 0;
    return 0;
  }
  uint32_t sum = 0;
  for (int i = 0; i < s.window; i++) sum += s.outputs[i];
  s.average = (uint8_t)(sum / s.window);
  if (s.average > s.peak) s.peak = s.average;
  return s.average;
}

// Puts one feature row into the slot's input, and runs the model once the
// input is full. Returns whether it ran.
bool
add_row(Slot &s, const uint16_t *features)
{
  int8_t *row = s.input->data.int8 + s.pending * kFeatures;
  for (int i = 0; i < kFeatures; i++) {
    float x = (float)features[i] * kFeatureScale;
    int32_t q = (int32_t)(x / s.input_scale + (x >= 0 ? 0.5f : -0.5f)) + s.input_zero_point;
    if (q < -128) q = -128;
    if (q > 127) q = 127;
    row[i] = (int8_t)q;
  }
  if (++s.pending < s.stride) return false;
  s.pending = 0;

  int64_t started = esp_timer_get_time();
  TfLiteStatus status = s.interpreter->Invoke();
  uint32_t us = (uint32_t)(esp_timer_get_time() - started);
  runs++;
  run_us_total += us;
  if (us > run_us_max) run_us_max = us;
  if (status != kTfLiteOk) {
    ESP_LOGW(TAG, "invoke failed");
    return false;
  }
  push_output(s, s.output->data.uint8[0]);
  return true;
}

void
on_features(const uint16_t *features)
{
  Slot &word = slots[WAKE_WORD_SLOT_WORD];
  Slot &vad = slots[WAKE_WORD_SLOT_VAD];
  if (vad.loaded && add_row(vad, features) && vad.average >= vad.cutoff) voice_hold = kVoiceHoldSteps;
  bool ran = word.loaded && add_row(word, features);
  bool voice = !vad.loaded || vad.outputs_seen < vad.window || voice_hold > 0;
  if (voice_hold > 0) voice_hold--;
  if (!ran || cooldown > 0) {
    if (cooldown > 0) cooldown--;
    return;
  }
  if (word.average >= word.cutoff && voice) {
    detections++;
    cooldown = kCooldownSteps;
    forget(word);
    WakeAudio_hold(&wake_audio);
    ESP_LOGI(TAG, "heard the wake word");
  }
}

} // namespace

extern "C" int
WakeWord_load(int slot, const uint8_t *model, size_t model_bytes, size_t arena_bytes, uint8_t cutoff, int window)
{
  if (slot < 0 || slot >= WAKE_WORD_SLOTS || !model || model_bytes < 8 || arena_bytes == 0 || window < 1 ||
      window > kMaxWindow) {
    return WAKE_WORD_ERR_ARGUMENT;
  }
  // A .tflite file is a flatbuffer with the identifier "TFL3" at offset 4. A
  // file read as text, or another file, fails here instead of in TFLM.
  if (memcmp(model + 4, "TFL3", 4) != 0) return WAKE_WORD_ERR_NOT_A_MODEL;
  ensure_lock();
  if (!resolver_ready) {
    add_ops(resolver);
    resolver_ready = true;
  }

  Slot s;
  memset(&s, 0, sizeof(s));
  // The flatbuffer is read in place for as long as the model runs, so keep a copy.
  // PSRAM is fine: TFLM reads the weights from it a little slower.
  s.model_bytes = (uint8_t *)heap_caps_aligned_alloc(16, model_bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!s.model_bytes) s.model_bytes = (uint8_t *)heap_caps_aligned_alloc(16, model_bytes, MALLOC_CAP_8BIT);
  arena_bytes += kArenaHeadroom;
  s.arena = (uint8_t *)alloc_fast(arena_bytes);
  if (!s.model_bytes || !s.arena) {
    free_slot(s);
    return WAKE_WORD_ERR_NO_MEMORY;
  }
  memcpy(s.model_bytes, model, model_bytes);
  // TFLM reads the flatbuffer without its length, so a truncated or broken
  // file would make it read past the end and crash, which no rescue in Ruby
  // can catch. The verifier checks every offset against the length first.
  flatbuffers::Verifier verifier(s.model_bytes, model_bytes);
  if (!tflite::VerifyModelBuffer(verifier)) {
    free_slot(s);
    return WAKE_WORD_ERR_NOT_A_MODEL;
  }
  const tflite::Model *m = tflite::GetModel(s.model_bytes);
  if (m->version() != TFLITE_SCHEMA_VERSION) {
    free_slot(s);
    return WAKE_WORD_ERR_NOT_A_MODEL;
  }
  s.allocator = tflite::MicroAllocator::Create(s.arena, arena_bytes);
  s.variables = s.allocator ? tflite::MicroResourceVariables::Create(s.allocator, kResourceVariables) : nullptr;
  if (!s.variables) {
    free_slot(s);
    return WAKE_WORD_ERR_ALLOCATE;
  }
  void *storage = heap_caps_malloc(sizeof(tflite::MicroInterpreter), MALLOC_CAP_8BIT);
  if (!storage) {
    free_slot(s);
    return WAKE_WORD_ERR_NO_MEMORY;
  }
  s.interpreter = new (storage) tflite::MicroInterpreter(m, resolver, s.allocator, s.variables);
  if (s.interpreter->AllocateTensors() != kTfLiteOk) {
    ESP_LOGE(TAG, "AllocateTensors failed: arena %u bytes may be too small", (unsigned)arena_bytes);
    free_slot(s);
    return WAKE_WORD_ERR_ALLOCATE;
  }
  s.input = s.interpreter->input(0);
  s.output = s.interpreter->output(0);
  // Input [1, stride, 40] int8, output [1, 1] uint8.
  if (s.input->type != kTfLiteInt8 || s.input->dims->size != 3 || s.input->dims->data[2] != kFeatures ||
      s.input->dims->data[1] < 1 || s.input->dims->data[1] > kMaxStride || s.output->type != kTfLiteUInt8) {
    free_slot(s);
    return WAKE_WORD_ERR_SHAPE;
  }
  s.stride = s.input->dims->data[1];
  s.input_scale = s.input->params.scale;
  s.input_zero_point = s.input->params.zero_point;
  s.cutoff = cutoff;
  s.window = window;
  s.loaded = true;

  xSemaphoreTake(lock, portMAX_DELAY);
  if (!ensure_frontend()) {
    xSemaphoreGive(lock);
    free_slot(s);
    return WAKE_WORD_ERR_FRONTEND;
  }
  // Swapped while the reader cannot run the model.
  if (slots[slot].loaded) free_slot(slots[slot]);
  slots[slot] = s;
  // In PSRAM, as it is only read after the word. Without it, the word is still
  // heard.
  if (!wake_audio.buf) {
    size_t bytes = kWakeAudioSamples * sizeof(int16_t);
    WakeAudio_init(&wake_audio, (int16_t *)heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT), kWakeAudioSamples);
    if (!wake_audio.buf) ESP_LOGW(TAG, "no memory to keep the sound of the word");
  }
  xSemaphoreGive(lock);

  ESP_LOGI(TAG, "slot %d: model %u bytes, arena %u bytes (%u used, %s), stride %d, cutoff %u, window %d", slot,
           (unsigned)model_bytes, (unsigned)arena_bytes, (unsigned)slots[slot].interpreter->arena_used_bytes(),
           esp_ptr_external_ram(slots[slot].arena) ? "PSRAM" : "internal", slots[slot].stride, cutoff, window);
  return 0;
}

extern "C" void
WakeWord_unload(int slot)
{
  if (slot < 0 || slot >= WAKE_WORD_SLOTS) return;
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  if (slots[slot].loaded) free_slot(slots[slot]);
  if (!any_loaded() && frontend_ready) {
    FrontendFreeStateContents(&frontend);
    frontend_ready = false;
    heap_caps_free(wake_audio.buf);
    WakeAudio_init(&wake_audio, nullptr, 0);
  }
  xSemaphoreGive(lock);
}

extern "C" void
WakeWord_set_enabled(bool value)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  if (value && !enabled) {
    // The frontend keeps its noise estimate and gain from before the pause,
    // which suit the room better than starting over: in tests the word was
    // missed more often in the first second after a reset. What the models
    // heard before the pause is dropped.
    for (auto &s : slots) {
      if (s.loaded) forget(s);
    }
    // The samples in the frontend's window are from before the pause too:
    // the first features after it would join sounds seconds apart.
    if (frontend_ready) WindowReset(&frontend.window);
    WakeAudio_clear(&wake_audio);
  }
  enabled = value;
  xSemaphoreGive(lock);
}

extern "C" bool
WakeWord_enabled(void)
{
  return enabled;
}

extern "C" int
WakeWord_take_detections(void)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  int n = detections;
  detections = 0;
  xSemaphoreGive(lock);
  return n;
}

extern "C" int
WakeWord_take_peak(int slot)
{
  if (slot < 0 || slot >= WAKE_WORD_SLOTS) return 0;
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  int peak = slots[slot].peak;
  slots[slot].peak = 0;
  xSemaphoreGive(lock);
  return peak;
}

extern "C" void
WakeWord_reset(void)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  detections = 0;
  cooldown = 0;
  voice_hold = 0;
  for (auto &s : slots) {
    if (s.loaded) forget(s);
  }
  if (frontend_ready) WindowReset(&frontend.window);
  WakeAudio_clear(&wake_audio);
  xSemaphoreGive(lock);
}

extern "C" size_t
WakeWord_audio_bytes(void)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  size_t left = WakeAudio_left(&wake_audio);
  xSemaphoreGive(lock);
  return left * sizeof(int16_t);
}

extern "C" size_t
WakeWord_take_audio(int16_t *out, size_t max_samples)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  size_t n = WakeAudio_take(&wake_audio, out, max_samples);
  xSemaphoreGive(lock);
  return n;
}

extern "C" void
WakeWord_take_stats(uint32_t *runs_out, uint32_t *average_us, uint32_t *max_us)
{
  ensure_lock();
  xSemaphoreTake(lock, portMAX_DELAY);
  *runs_out = runs;
  *average_us = runs ? (uint32_t)(run_us_total / runs) : 0;
  *max_us = run_us_max;
  runs = 0;
  run_us_total = 0;
  run_us_max = 0;
  xSemaphoreGive(lock);
}

extern "C" void
WakeWord_feed(const int16_t *samples, size_t count)
{
  if (!lock || !enabled) return;
  // The Ruby task takes the lock for a few microseconds each time it asks
  // whether the word was heard, and loading a model takes it a little longer.
  // The reader waits for it rather than drop a block, which would leave a gap
  // of 32ms in the middle of the word. The 1s of DMA buffers absorbs the wait;
  // only a wait past kFeedWaitMs, as while a model loads, drops the block.
  if (xSemaphoreTake(lock, pdMS_TO_TICKS(kFeedWaitMs) + 1) != pdTRUE) return;
  if (enabled && frontend_ready && slots[WAKE_WORD_SLOT_WORD].loaded) {
    WakeAudio_add(&wake_audio, samples, count);
    while (count > 0) {
      size_t read = 0;
      FrontendOutput out = FrontendProcessSamples(&frontend, samples, count, &read);
      samples += read;
      count -= read;
      if (out.values && out.size == kFeatures) on_features(out.values);
      if (read == 0) break;
    }
  }
  xSemaphoreGive(lock);
}
