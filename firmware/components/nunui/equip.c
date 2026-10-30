#include <string.h>

#include "driver/gpio.h"
#include "driver/rmt_encoder.h"
#include "driver/rmt_tx.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "nunui_equip.h"
#include "nunui_pad.h"

static const char *TAG = "equip";

#define RESOLUTION_HZ (10 * 1000 * 1000) // 0.1us per tick
// SK6812: 0 is 0.3us High and 0.9us Low, 1 is 0.6us and 0.6us.
#define T0H 3
#define T0L 9
#define T1H 6
#define T1L 6
// The reset and latch Low of 300us. Some SK6812 need more than 80us, and the
// lightstick's 100uF loses only a few mV in it.
#define RESET_TICKS 3000 // two halves of a symbol

#define MAX_LEDS 8
#define RAMP_SYMBOLS 100
#define RAMP_PERIOD 200 // 20us, so the soft start takes 2ms
#define TX_TIMEOUT_MS 20

// While LINE_R is 5V, G2 is clamped at about 3.3V by the BAT54S. A short pulls
// it to near 0V. The ADC tops out near 3.1V, so the threshold leaves room below.
#define SHORT_MV 2500
#define START_CHECK_US 4000
#define START_POLL_US 250
#define MONITOR_PERIOD_US 2000
#define MONITOR_LOW_COUNT 2
#define SHORT_COOLDOWN_US (5 * 1000 * 1000)

static int data_pin = -1;
static int oe_n_pin = -1;
static int sense_pin = -1;
static rmt_channel_handle_t channel;
static rmt_encoder_handle_t encoder;
static esp_timer_handle_t monitor;
static SemaphoreHandle_t tx_lock;

static volatile equip_state_t state = EQUIP_OFF;
static volatile int64_t short_at;
static volatile int sense_mv = -1;
static int low_count;
static uint8_t max_brightness = 77; // about 30%

static rmt_symbol_word_t symbols[2 + MAX_LEDS * 24];
static rmt_symbol_word_t ramp[RAMP_SYMBOLS];

static rmt_symbol_word_t
symbol(int level0, int ticks0, int level1, int ticks1)
{
  return (rmt_symbol_word_t){ .level0 = level0, .duration0 = ticks0, .level1 = level1, .duration1 = ticks1 };
}

static esp_err_t
send(const rmt_symbol_word_t *data, size_t count, int eot_level)
{
  rmt_transmit_config_t cfg = { .loop_count = 0, .flags.eot_level = eot_level };
  esp_err_t err = rmt_transmit(channel, encoder, data, count * sizeof(rmt_symbol_word_t), &cfg);
  if (err != ESP_OK) return err;
  return rmt_tx_wait_all_done(channel, TX_TIMEOUT_MS);
}

// Leaves the data pin at `level` after a 0.2us blip of the same level.
static void
send_level(int level)
{
  rmt_symbol_word_t s = symbol(level, 1, level, 1);
  send(&s, 1, level);
}

// Cuts LINE_R at once. Called from the monitor, so it only touches OE#.
static void
cut(void)
{
  gpio_set_level(oe_n_pin, 1);
  state = EQUIP_SHORT;
  short_at = esp_timer_get_time();
}

static void
watch(void *arg)
{
  if (state != EQUIP_ON) return;
  // A frame toggles LINE_R, so read it only between frames.
  if (xSemaphoreTake(tx_lock, 0) != pdTRUE) return;
  int mv = Pad_read_mv(sense_pin, PAD_PULL_NONE);
  xSemaphoreGive(tx_lock);
  if (mv < 0) return;
  sense_mv = mv;
  if (mv >= SHORT_MV) {
    low_count = 0;
    return;
  }
  if (++low_count >= MONITOR_LOW_COUNT) {
    cut();
    esp_timer_stop(monitor);
    ESP_LOGW(TAG, "short on LINE_R (%dmV), cut", mv);
  }
}

int
Equip_init(int data, int oe_n, int sense)
{
  if (channel) return 0;
  data_pin = data;
  oe_n_pin = oe_n;
  sense_pin = sense;

  // OE# High first, so that LINE_R stays off whatever the data pin does.
  gpio_config_t oe_cfg = { .pin_bit_mask = 1ULL << oe_n_pin, .mode = GPIO_MODE_OUTPUT };
  gpio_set_level(oe_n_pin, 1);
  if (gpio_config(&oe_cfg) != ESP_OK) return -1;
  gpio_set_level(oe_n_pin, 1);

  tx_lock = xSemaphoreCreateMutex();
  if (!tx_lock) return -2;

  rmt_tx_channel_config_t tx_cfg = {
    .gpio_num = data_pin,
    .clk_src = RMT_CLK_SRC_DEFAULT,
    .resolution_hz = RESOLUTION_HZ,
    .mem_block_symbols = 48,
    .trans_queue_depth = 2,
    .flags.init_level = 0,
  };
  if (rmt_new_tx_channel(&tx_cfg, &channel) != ESP_OK) {
    channel = NULL;
    return -3;
  }
  rmt_copy_encoder_config_t enc_cfg = {};
  if (rmt_new_copy_encoder(&enc_cfg, &encoder) != ESP_OK || rmt_enable(channel) != ESP_OK) {
    rmt_del_channel(channel);
    channel = NULL;
    return -4;
  }
  send_level(0);

  esp_timer_create_args_t timer_cfg = { .callback = watch, .name = "equip" };
  if (esp_timer_create(&timer_cfg, &monitor) != ESP_OK) return -5;

  // The soft start: 20us periods whose High grows from 5% to 95%.
  for (int i = 0; i < RAMP_SYMBOLS; i++) {
    int high = RAMP_PERIOD / 20 + i * (RAMP_PERIOD * 9 / 10) / (RAMP_SYMBOLS - 1);
    ramp[i] = symbol(1, high, 0, RAMP_PERIOD - high);
  }
  ESP_LOGI(TAG, "ready: data=%d oe#=%d sense=%d", data_pin, oe_n_pin, sense_pin);
  return 0;
}

equip_state_t
Equip_start(void)
{
  if (!channel) return EQUIP_OFF;
  if (state == EQUIP_ON) return state;
  if (state == EQUIP_SHORT) {
    if (esp_timer_get_time() - short_at < SHORT_COOLDOWN_US) return state;
    state = EQUIP_OFF;
  }
  Pad_block_touch(sense_pin, true);

  xSemaphoreTake(tx_lock, portMAX_DELAY);
  // Always switch OE# with the data pin Low, so that DIN sees no extra edge.
  send_level(0);
  gpio_set_level(oe_n_pin, 0);
  // An empty 100uF through R4 10ohm would draw up to 0.5A, so charge it with
  // a widening PWM and stay High after it.
  send(ramp, RAMP_SYMBOLS, 1);

  bool ok = false;
  for (int waited = 0; waited <= START_CHECK_US; waited += START_POLL_US) {
    int mv = Pad_read_mv(sense_pin, PAD_PULL_NONE);
    sense_mv = mv;
    if (mv >= SHORT_MV) {
      ok = true;
      break;
    }
    esp_rom_delay_us(START_POLL_US);
  }
  if (!ok) {
    cut();
    send_level(0);
    xSemaphoreGive(tx_lock);
    ESP_LOGW(TAG, "LINE_R stayed at %dmV, a short", sense_mv);
    return state;
  }
  state = EQUIP_ON;
  low_count = 0;
  xSemaphoreGive(tx_lock);
  esp_timer_start_periodic(monitor, MONITOR_PERIOD_US);
  return state;
}

equip_state_t
Equip_show(const uint8_t *rgb, size_t count)
{
  if (state != EQUIP_ON) return state;
  if (count > MAX_LEDS) count = MAX_LEDS;
  size_t n = 0;
  symbols[n++] = symbol(0, RESET_TICKS / 2, 0, RESET_TICKS / 2);
  for (size_t led = 0; led < count; led++) {
    // SK6812 takes green, red, blue.
    uint8_t grb[3] = { rgb[led * 3 + 1], rgb[led * 3], rgb[led * 3 + 2] };
    for (int c = 0; c < 3; c++) {
      uint8_t v = (uint8_t)((grb[c] * max_brightness + 127) / 255);
      for (int bit = 7; bit >= 0; bit--) {
        symbols[n++] = (v >> bit) & 1 ? symbol(1, T1H, 0, T1L) : symbol(1, T0H, 0, T0L);
      }
    }
  }
  symbols[n++] = symbol(0, RESET_TICKS / 2, 0, RESET_TICKS / 2);

  xSemaphoreTake(tx_lock, portMAX_DELAY);
  if (state == EQUIP_ON) send(symbols, n, 1);
  xSemaphoreGive(tx_lock);
  return state;
}

void
Equip_stop(bool release_touch)
{
  if (!channel) return;
  esp_timer_stop(monitor);
  xSemaphoreTake(tx_lock, portMAX_DELAY);
  send_level(0);
  gpio_set_level(oe_n_pin, 1);
  if (state == EQUIP_ON) state = EQUIP_OFF;
  xSemaphoreGive(tx_lock);
  if (release_touch) Pad_block_touch(sense_pin, false);
}

equip_state_t
Equip_state(void)
{
  return state;
}

void
Equip_set_max_brightness(uint8_t level)
{
  max_brightness = level;
}

int
Equip_sense_mv(void)
{
  return sense_mv;
}
