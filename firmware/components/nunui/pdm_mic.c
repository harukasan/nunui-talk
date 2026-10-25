#include <string.h>

#include "driver/i2s_pdm.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/task.h"

#include "pdm_mic.h"

static const char *TAG = "pdm_mic";

#define READ_CHUNK_BYTES 1024

static i2s_chan_handle_t rx_chan;
static RingbufHandle_t ring;
static TaskHandle_t reader_task;
static volatile bool running;
static volatile bool overflowed;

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
    if (xRingbufferSend(ring, chunk, n, 0) != pdTRUE) {
      overflowed = true;
    }
  }
  reader_task = NULL;
  vTaskDelete(NULL);
}

int
PDMMic_start(int clk_pin, int data_pin, uint32_t rate, size_t buffer_bytes)
{
  if (running) return 0;

  ring = xRingbufferCreate(buffer_bytes, RINGBUF_TYPE_BYTEBUF);
  if (!ring) return -1;

  i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  if (i2s_new_channel(&chan_cfg, NULL, &rx_chan) != ESP_OK) {
    vRingbufferDelete(ring);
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
  // 1.024MHz, below the 1.1MHz minimum of the MSM261DDB020.
  pdm_cfg.clk_cfg.dn_sample_mode = I2S_PDM_DSR_16S;
  if (i2s_channel_init_pdm_rx_mode(rx_chan, &pdm_cfg) != ESP_OK || i2s_channel_enable(rx_chan) != ESP_OK) {
    i2s_del_channel(rx_chan);
    rx_chan = NULL;
    vRingbufferDelete(ring);
    ring = NULL;
    return -3;
  }

  overflowed = false;
  running = true;
  if (xTaskCreate(reader, "pdm_mic", 3072, NULL, 5, &reader_task) != pdPASS) {
    running = false;
    PDMMic_stop();
    return -4;
  }
  ESP_LOGI(TAG, "started: clk=%d data=%d rate=%lu buffer=%u", clk_pin, data_pin, (unsigned long)rate, (unsigned)buffer_bytes);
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

bool
PDMMic_overflowed(void)
{
  bool value = overflowed;
  overflowed = false;
  return value;
}

void
PDMMic_stop(void)
{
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
    vRingbufferDelete(ring);
    ring = NULL;
  }
}
