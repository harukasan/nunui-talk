#include <string.h>

#include "driver/i2s_pdm.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/task.h"

#include "mic_decimator.h"
#include "pdm_mic.h"
#include "tone_listener.h"
#include "wake_word.h"

static const char *TAG = "pdm_mic";

// 32ms at 16kHz. As much time at 48kHz is MIC_DECIMATOR_FACTOR times that.
#define CHUNK_BYTES 1024
// Left out after a change of the rate, while the microphone, whose clock
// stopped, and the filters settle.
#define SETTLE_MS 50
#define CHANGE_WAIT_MS 500

static i2s_chan_handle_t rx_chan;
static RingbufHandle_t ring;
static TaskHandle_t reader_task;
static volatile bool running;
static volatile bool overflowed;
static float gain;
// What is recorded, and what is read from the microphone, which differ while
// ToneListener listens for high tones. Ruby asks for the second one, and the
// reader changes it.
static uint32_t mic_rate;
static volatile uint32_t wanted_rate;
static volatile uint32_t capture_rate;
static MicDecimator decimator;
static float dc;
static bool dc_ready;

static int16_t
clip(float y)
{
  if (y > 32767.0f) return 32767;
  if (y < -32768.0f) return -32768;
  return (int16_t)y;
}

// Follows the DC offset with a slow average (about 130ms), takes it away, and
// multiplies by the factor. The MSM261DDB020 gives an offset of about 1200,
// and speech at a normal distance is only a few hundred, which the live
// transcription often mishears, so it needs the gain.
static void
remove_dc(int16_t *samples, size_t count, uint32_t rate, float factor)
{
  float weight = (float)PDM_MIC_BASE_RATE / (2048.0f * (float)rate);
  for (size_t i = 0; i < count; i++) {
    float x = (float)samples[i];
    if (!dc_ready) {
      dc = x;
      dc_ready = true;
    }
    dc += (x - dc) * weight;
    samples[i] = clip((x - dc) * factor);
  }
}

// The DMA buffers overflow when the reader falls behind, and the samples are
// lost, as when the ring buffer is full.
static bool IRAM_ATTR
on_recv_overflow(i2s_chan_handle_t handle, i2s_event_data_t *event, void *user_ctx)
{
  overflowed = true;
  return false;
}

static i2s_pdm_rx_clk_config_t
clock_config(uint32_t rate)
{
  i2s_pdm_rx_clk_config_t clk_cfg = I2S_PDM_RX_CLK_DEFAULT_CONFIG(rate);
  // The clock must be within the 1.1 to 4.8MHz of the MSM261DDB020. At 16kHz,
  // oversampling 128x gives 2.048MHz (64x, the default, would give 1.024MHz),
  // and at 48kHz, 64x gives 3.072MHz (128x would give 6.144MHz).
  clk_cfg.dn_sample_mode = rate > PDM_MIC_BASE_RATE ? I2S_PDM_DSR_8S : I2S_PDM_DSR_16S;
  return clk_cfg;
}

// Runs in the reader task, between two reads.
static void
change_rate(uint32_t rate)
{
  i2s_channel_disable(rx_chan);
  i2s_pdm_rx_clk_config_t clk_cfg = clock_config(rate);
  esp_err_t err = i2s_channel_reconfig_pdm_rx_clock(rx_chan, &clk_cfg);
  if (err != ESP_OK) {
    // PDMMic_capture_at sees that it did not change.
    ESP_LOGE(TAG, "changing to %luHz: %s", (unsigned long)rate, esp_err_to_name(err));
    rate = capture_rate;
    wanted_rate = rate;
    clk_cfg = clock_config(rate);
    i2s_channel_reconfig_pdm_rx_clock(rx_chan, &clk_cfg);
  } else {
    // The offset shows whether both rates give the samples the same scale.
    ESP_LOGI(TAG, "%lu to %luHz, dc=%d", (unsigned long)capture_rate, (unsigned long)rate, (int)dc);
  }
  err = i2s_channel_enable(rx_chan);
  if (err != ESP_OK) ESP_LOGE(TAG, "i2s_channel_enable: %s", esp_err_to_name(err));
  MicDecimator_init(&decimator);
  capture_rate = rate;
}

// Moves samples from the I2S DMA buffers into the ring buffer, so that recording
// continues while the Ruby side is busy sending over the network.
static void
reader(void *arg)
{
  static uint8_t chunk[CHUNK_BYTES * MIC_DECIMATOR_FACTOR];
  size_t settling = 0;
  while (running) {
    if (wanted_rate != capture_rate) {
      change_rate(wanted_rate);
      settling = capture_rate * SETTLE_MS / 1000 * sizeof(int16_t);
    }
    bool high = capture_rate != mic_rate;
    size_t n = 0;
    if (i2s_channel_read(rx_chan, chunk, high ? sizeof(chunk) : CHUNK_BYTES, &n, 100 /* ms */) != ESP_OK || n == 0) {
      continue;
    }
    if (settling > 0) {
      settling -= n < settling ? n : settling;
      continue;
    }
    int16_t *samples = (int16_t *)chunk;
    size_t count = n / sizeof(int16_t);
    if (high) {
      // ToneListener takes them without the gain, which would clip a tone
      // under loud music.
      remove_dc(samples, count, capture_rate, 1.0f);
      ToneListener_feed(samples, count);
      count = MicDecimator_process(&decimator, samples, count, samples);
      for (size_t i = 0; i < count; i++) samples[i] = clip((float)samples[i] * gain);
    } else {
      remove_dc(samples, count, capture_rate, gain);
    }
    // Listens for the wake word in the same samples. It returns at once when
    // no model is loaded or it is paused, and otherwise takes a few ms every
    // 30ms, which the DMA buffers (1s, or 333ms at 48kHz) absorb.
    WakeWord_feed(samples, count);
    // Hands the samples to ToneListener, if it listens, without waiting.
    if (!high) ToneListener_feed(samples, count);
    if (xRingbufferSend(ring, samples, count * sizeof(int16_t), 0) != pdTRUE) {
      overflowed = true;
    }
  }
  reader_task = NULL;
  vTaskDelete(NULL);
}

int
PDMMic_start(int clk_pin, int data_pin, uint32_t rate, size_t buffer_bytes, int gain_factor)
{
  if (running) return 0;
  gain = gain_factor > 0 ? (float)gain_factor : 1.0f;
  dc_ready = false;

  // In PSRAM, so that the buffer can hold the seconds of the TLS handshake.
  ring = xRingbufferCreateWithCaps(buffer_bytes, RINGBUF_TYPE_BYTEBUF, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!ring) return -1;

  i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  // 1s of DMA buffers. The default 90ms lost the reader's samples while the
  // nui connected to the server after the chime, such as けん of じゃんけん.
  chan_cfg.dma_desc_num = 16;
  chan_cfg.dma_frame_num = 1000;
  if (i2s_new_channel(&chan_cfg, NULL, &rx_chan) != ESP_OK) {
    vRingbufferDeleteWithCaps(ring);
    ring = NULL;
    return -2;
  }

  i2s_pdm_rx_config_t pdm_cfg = {
    .clk_cfg = clock_config(rate),
    .slot_cfg = I2S_PDM_RX_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
    .gpio_cfg = {
      .clk = clk_pin,
      .din = data_pin,
      .invert_flags = { .clk_inv = false },
    },
  };
  i2s_event_callbacks_t callbacks = { .on_recv_q_ovf = on_recv_overflow };
  if (i2s_channel_init_pdm_rx_mode(rx_chan, &pdm_cfg) != ESP_OK ||
      i2s_channel_register_event_callback(rx_chan, &callbacks, NULL) != ESP_OK || i2s_channel_enable(rx_chan) != ESP_OK) {
    i2s_del_channel(rx_chan);
    rx_chan = NULL;
    vRingbufferDeleteWithCaps(ring);
    ring = NULL;
    return -3;
  }

  overflowed = false;
  mic_rate = rate;
  wanted_rate = rate;
  capture_rate = rate;
  running = true;
  // On core 1, away from the Ruby VM and Wi-Fi: on core 0 the reader stopped
  // for 200-850ms at a time during the TLS handshake, more than the DMA holds.
  // 8KB, as the wake word model runs in this task too (3KB was enough without it).
  if (xTaskCreatePinnedToCore(reader, "pdm_mic", 8192, NULL, 5, &reader_task, 1) != pdPASS) {
    running = false;
    PDMMic_stop();
    return -4;
  }
  ESP_LOGI(TAG, "started: clk=%d data=%d rate=%lu buffer=%u gain=%d psram_free=%u", clk_pin, data_pin, (unsigned long)rate,
           (unsigned)buffer_bytes, gain_factor, (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
  return 0;
}

size_t
PDMMic_read(uint8_t *buf, size_t max)
{
  if (!ring) return 0;
  size_t total = 0;
  // A byte buffer may return the data in two pieces when it wraps around.
  while (total < max) {
    size_t n = 0;
    uint8_t *item = xRingbufferReceiveUpTo(ring, &n, 0, max - total);
    if (!item) break;
    memcpy(buf + total, item, n);
    vRingbufferReturnItem(ring, item);
    total += n;
  }
  return total;
}

size_t
PDMMic_clear(void)
{
  if (!ring) return 0;
  size_t total = 0;
  size_t n = 0;
  uint8_t *item;
  while ((item = xRingbufferReceiveUpTo(ring, &n, 0, SIZE_MAX)) != NULL) {
    vRingbufferReturnItem(ring, item);
    total += n;
  }
  return total;
}

bool
PDMMic_overflowed(void)
{
  bool value = overflowed;
  overflowed = false;
  return value;
}

uint32_t
PDMMic_rate(void)
{
  return running ? mic_rate : 0;
}

float
PDMMic_gain(void)
{
  return gain;
}

bool
PDMMic_capture_at(uint32_t rate, bool wait)
{
  if (!running) return false;
  if (rate != mic_rate && (mic_rate != PDM_MIC_BASE_RATE || rate != PDM_MIC_HIGH_RATE)) return false;
  wanted_rate = rate;
  if (!wait) return true;
  for (int waited = 0; capture_rate != rate && wanted_rate == rate && waited < CHANGE_WAIT_MS; waited += 10) {
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  return capture_rate == rate;
}

void
PDMMic_stop(void)
{
  ToneListener_stop();
  running = false;
  // The reader task exits within one read timeout.
  for (int i = 0; i < 20 && reader_task; i++) {
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  if (rx_chan) {
    i2s_channel_disable(rx_chan);
    i2s_del_channel(rx_chan);
    rx_chan = NULL;
  }
  if (ring) {
    vRingbufferDeleteWithCaps(ring);
    ring = NULL;
  }
}
