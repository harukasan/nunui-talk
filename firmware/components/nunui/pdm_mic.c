#include <math.h>
#include <string.h>

#include "driver/i2s_pdm.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/task.h"

#include "pdm_mic.h"
#include "wake_word.h"

static const char *TAG = "pdm_mic";

#define READ_CHUNK_BYTES 1024

static i2s_chan_handle_t rx_chan;
static RingbufHandle_t ring;
static TaskHandle_t reader_task;
static volatile bool running;
static volatile bool overflowed;
static float gain;
static float dc;
static bool dc_ready;
static uint32_t mic_rate;

// The probe measures the power of a few frequencies over each 100ms with the
// Goertzel algorithm, to check what reaches the microphone (such as the 19kHz
// tones of a penlight). The reader task feeds it, and Ruby reads the last block.
#define PROBE_MAX 12
static portMUX_TYPE probe_mux = portMUX_INITIALIZER_UNLOCKED;
static int probe_count;
static float probe_coeff[PROBE_MAX];
static float probe_s1[PROBE_MAX];
static float probe_s2[PROBE_MAX];
static uint32_t probe_filled;
static float probe_power[PROBE_MAX];
static uint32_t probe_seq;

// Follows the DC offset with a slow average (about 130ms at 16kHz), takes it
// away, and multiplies by the gain. The MSM261DDB020 gives an offset of about
// 1200, and speech at a normal distance is only a few hundred, which the live
// transcription often mishears.
static void
amplify(int16_t *samples, size_t count)
{
  for (size_t i = 0; i < count; i++) {
    float x = (float)samples[i];
    if (!dc_ready) {
      dc = x;
      dc_ready = true;
    }
    dc += (x - dc) / 2048.0f;
    float y = (x - dc) * gain;
    if (y > 32767.0f) y = 32767.0f;
    if (y < -32768.0f) y = -32768.0f;
    samples[i] = (int16_t)y;
  }
}

static void
probe_feed(const int16_t *samples, size_t count)
{
  uint32_t block = mic_rate / 10;
  int n = probe_count;
  for (size_t i = 0; i < count; i++) {
    float x = (float)samples[i];
    for (int k = 0; k < n; k++) {
      float s0 = x + probe_coeff[k] * probe_s1[k] - probe_s2[k];
      probe_s2[k] = probe_s1[k];
      probe_s1[k] = s0;
    }
    if (++probe_filled < block) continue;
    float norm = (float)block * (float)block;
    taskENTER_CRITICAL(&probe_mux);
    for (int k = 0; k < n; k++) {
      float s1 = probe_s1[k], s2 = probe_s2[k];
      probe_power[k] = (s1 * s1 + s2 * s2 - probe_coeff[k] * s1 * s2) / norm;
    }
    probe_seq++;
    taskEXIT_CRITICAL(&probe_mux);
    for (int k = 0; k < n; k++) probe_s1[k] = probe_s2[k] = 0.0f;
    probe_filled = 0;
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

// Moves samples from the I2S DMA buffers into the ring buffer, so that recording
// continues while the Ruby side is busy sending over the network.
static void
reader(void *arg)
{
  static uint8_t chunk[READ_CHUNK_BYTES];
  while (running) {
    size_t n = 0;
    if (i2s_channel_read(rx_chan, chunk, sizeof(chunk), &n, 100 /* ms */) != ESP_OK || n == 0) {
      continue;
    }
    amplify((int16_t *)chunk, n / sizeof(int16_t));
    if (probe_count > 0) {
      probe_feed((const int16_t *)chunk, n / sizeof(int16_t));
    }
    // Listens for the wake word in the same samples. It returns at once when
    // no model is loaded or it is paused, and otherwise takes a few ms every
    // 30ms, which the 1s of DMA buffers absorbs. The model takes 16kHz only.
    if (mic_rate == 16000) {
      WakeWord_feed((const int16_t *)chunk, n / sizeof(int16_t));
    }
    if (xRingbufferSend(ring, chunk, n, 0) != pdTRUE) {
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
  mic_rate = rate;
  probe_count = 0;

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
    .clk_cfg = I2S_PDM_RX_CLK_DEFAULT_CONFIG(rate),
    .slot_cfg = I2S_PDM_RX_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
    .gpio_cfg = {
      .clk = clk_pin,
      .din = data_pin,
      .invert_flags = { .clk_inv = false },
    },
  };
  // Oversample 128x: at 16kHz the PDM clock is 2.048MHz. The default 64x gives
  // 1.024MHz, below the 1.1MHz minimum of the MSM261DDB020. Above 16kHz, 64x:
  // at 48kHz the clock is 3.072MHz.
  pdm_cfg.clk_cfg.dn_sample_mode = rate > 16000 ? I2S_PDM_DSR_8S : I2S_PDM_DSR_16S;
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

int
PDMMic_probe(const uint32_t *freqs, int count)
{
  if (count < 0 || count > PROBE_MAX || !running) return -1;
  for (int k = 0; k < count; k++) {
    if (freqs[k] == 0 || freqs[k] * 2 >= mic_rate) return -2;
  }
  // Stops the reader's use of the probe before changing it. The reader reads
  // probe_count once per chunk, so it may finish one chunk with the old values.
  probe_count = 0;
  vTaskDelay(pdMS_TO_TICKS(50));
  for (int k = 0; k < count; k++) {
    probe_coeff[k] = 2.0f * cosf(2.0f * (float)M_PI * (float)freqs[k] / (float)mic_rate);
    probe_s1[k] = probe_s2[k] = 0.0f;
    probe_power[k] = 0.0f;
  }
  probe_filled = 0;
  probe_count = count;
  return 0;
}

int
PDMMic_probe_levels(int32_t *decibels, int max, uint32_t *seq)
{
  int n = probe_count < max ? probe_count : max;
  float power[PROBE_MAX];
  taskENTER_CRITICAL(&probe_mux);
  for (int k = 0; k < n; k++) power[k] = probe_power[k];
  *seq = probe_seq;
  taskEXIT_CRITICAL(&probe_mux);
  for (int k = 0; k < n; k++) {
    decibels[k] = (int32_t)lroundf(100.0f * log10f(power[k] + 1e-6f));
  }
  return n;
}

void
PDMMic_stop(void)
{
  probe_count = 0;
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
