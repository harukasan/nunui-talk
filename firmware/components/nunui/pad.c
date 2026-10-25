#include "driver/gpio.h"
#include "driver/rtc_io.h"
#include "driver/touch_sens.h"
#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "nunui_pad.h"

static const char *TAG = "pad";

#define MAX_PIN 14 // TOUCH1..TOUCH14 are GPIO1..GPIO14 on the ESP32-S3
#define PULL_SETTLE_US 100
#define SAMPLES 8

static SemaphoreHandle_t lock;
static adc_oneshot_unit_handle_t adc;
static adc_cali_handle_t cali;
static uint32_t adc_ready_mask;

static touch_sensor_handle_t touch;
static touch_channel_handle_t channels[MAX_PIN + 1];
static uint32_t wanted_mask;
static uint32_t blocked_mask;
static uint32_t active_mask;

static bool
valid_pin(int pin)
{
  return pin >= 1 && pin <= MAX_PIN;
}

static bool
init(void)
{
  if (lock) return true;
  lock = xSemaphoreCreateMutex();
  if (!lock) return false;
  adc_oneshot_unit_init_cfg_t unit_cfg = { .unit_id = ADC_UNIT_1 };
  if (adc_oneshot_new_unit(&unit_cfg, &adc) != ESP_OK) {
    ESP_LOGE(TAG, "ADC1 is already in use");
    adc = NULL;
  }
  adc_cali_curve_fitting_config_t cali_cfg = {
    .unit_id = ADC_UNIT_1,
    .atten = ADC_ATTEN_DB_12,
    .bitwidth = ADC_BITWIDTH_DEFAULT,
  };
  if (adc_cali_create_scheme_curve_fitting(&cali_cfg, &cali) != ESP_OK) {
    ESP_LOGW(TAG, "no ADC calibration, the voltages are rough");
    cali = NULL;
  }
  return true;
}

static void
delete_touch(void)
{
  if (!touch) return;
  touch_sensor_stop_continuous_scanning(touch);
  touch_sensor_disable(touch);
  for (int pin = 1; pin <= MAX_PIN; pin++) {
    if (channels[pin]) {
      touch_sensor_del_channel(channels[pin]);
      channels[pin] = NULL;
    }
  }
  touch_sensor_del_controller(touch);
  touch = NULL;
  active_mask = 0;
}

// Recreates the touch controller for the wanted pins that are not blocked.
// The driver adds or removes channels only while the controller is disabled.
static int
apply_touch(void)
{
  uint32_t mask = wanted_mask & ~blocked_mask;
  if (mask == active_mask && (mask == 0 || touch)) return 0;
  delete_touch();
  if (mask == 0) return 0;

  touch_sensor_sample_config_t sample_cfg[TOUCH_SAMPLE_CFG_NUM] = {
    TOUCH_SENSOR_V2_DEFAULT_SAMPLE_CONFIG(500, TOUCH_VOLT_LIM_L_0V5, TOUCH_VOLT_LIM_H_2V2),
  };
  // The other hand, a lightstick or another nui may be on the pad, so do not
  // tie it to GND while the other pad is measured.
  sample_cfg[0].idle_conn = TOUCH_IDLE_CONN_HIGHZ;
  touch_sensor_config_t sens_cfg = TOUCH_SENSOR_DEFAULT_BASIC_CONFIG(1, sample_cfg);
  if (touch_sensor_new_controller(&sens_cfg, &touch) != ESP_OK) {
    touch = NULL;
    return -1;
  }
  touch_channel_config_t chan_cfg = {
    .active_thresh = { 2000 }, // not used, Ruby compares the values itself
    .charge_speed = TOUCH_CHARGE_SPEED_7,
    .init_charge_volt = TOUCH_INIT_CHARGE_VOLT_DEFAULT,
  };
  for (int pin = 1; pin <= MAX_PIN; pin++) {
    if (!(mask & (1u << pin))) continue;
    if (touch_sensor_new_channel(touch, pin, &chan_cfg, &channels[pin]) != ESP_OK) {
      channels[pin] = NULL;
      delete_touch();
      return -2;
    }
  }
  touch_sensor_filter_config_t filter_cfg = TOUCH_SENSOR_DEFAULT_FILTER_CONFIG();
  if (touch_sensor_config_filter(touch, &filter_cfg) != ESP_OK ||
      touch_sensor_enable(touch) != ESP_OK ||
      touch_sensor_start_continuous_scanning(touch) != ESP_OK) {
    delete_touch();
    return -3;
  }
  active_mask = mask;
  ESP_LOGI(TAG, "touch scanning 0x%lx", (unsigned long)mask);
  return 0;
}

int
Pad_touch_start(uint32_t pin_mask)
{
  if (!init()) return -10;
  pin_mask &= ((1u << (MAX_PIN + 1)) - 1) & ~1u;
  xSemaphoreTake(lock, portMAX_DELAY);
  wanted_mask = pin_mask;
  int err = apply_touch();
  xSemaphoreGive(lock);
  return err;
}

void
Pad_touch_stop(void)
{
  if (!init()) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  wanted_mask = 0;
  apply_touch();
  xSemaphoreGive(lock);
}

int
Pad_touch_read(int pin, uint32_t *value)
{
  if (!init() || !valid_pin(pin)) return -1;
  xSemaphoreTake(lock, portMAX_DELAY);
  int err = -2;
  if (channels[pin] && touch_channel_read_data(channels[pin], TOUCH_CHAN_DATA_TYPE_SMOOTH, value) == ESP_OK) {
    err = 0;
  }
  xSemaphoreGive(lock);
  return err;
}

static void
set_pull(int pin, pad_pull_t pull)
{
  // The pad may be on the digital or the RTC side of the IO mux, so set both.
  gpio_set_pull_mode(pin, pull == PAD_PULL_UP ? GPIO_PULLUP_ONLY : pull == PAD_PULL_DOWN ? GPIO_PULLDOWN_ONLY : GPIO_FLOATING);
  if (pull == PAD_PULL_UP) {
    rtc_gpio_pullup_en(pin);
    rtc_gpio_pulldown_dis(pin);
  } else if (pull == PAD_PULL_DOWN) {
    rtc_gpio_pullup_dis(pin);
    rtc_gpio_pulldown_en(pin);
  } else {
    rtc_gpio_pullup_dis(pin);
    rtc_gpio_pulldown_dis(pin);
  }
}

static int
read_mv_locked(int pin, pad_pull_t pull)
{
  if (!adc) return -2;
  adc_unit_t unit;
  adc_channel_t channel;
  if (adc_oneshot_io_to_channel(pin, &unit, &channel) != ESP_OK || unit != ADC_UNIT_1) return -3;
  if (!(adc_ready_mask & (1u << pin))) {
    adc_oneshot_chan_cfg_t chan_cfg = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_DEFAULT };
    if (adc_oneshot_config_channel(adc, channel, &chan_cfg) != ESP_OK) return -4;
    adc_ready_mask |= 1u << pin;
  }

  // The touch scanning drives the pad, so stop it while reading.
  bool scanning = touch && (active_mask & (1u << pin));
  if (scanning) touch_sensor_stop_continuous_scanning(touch);
  set_pull(pin, pull);
  if (pull != PAD_PULL_NONE) esp_rom_delay_us(PULL_SETTLE_US);
  int sum = 0;
  int count = 0;
  for (int i = 0; i < SAMPLES; i++) {
    int raw;
    if (adc_oneshot_read(adc, channel, &raw) == ESP_OK) {
      sum += raw;
      count++;
    }
  }
  set_pull(pin, PAD_PULL_NONE);
  if (scanning) touch_sensor_start_continuous_scanning(touch);
  if (count == 0) return -5;

  int raw = sum / count;
  int mv;
  if (!cali || adc_cali_raw_to_voltage(cali, raw, &mv) != ESP_OK) {
    mv = raw * 3100 / 4095; // 12dB attenuation tops out near 3.1V
  }
  return mv;
}

int
Pad_read_mv(int pin, pad_pull_t pull)
{
  if (!init()) return -10;
  if (!valid_pin(pin)) return -1;
  xSemaphoreTake(lock, portMAX_DELAY);
  int mv = read_mv_locked(pin, pull);
  xSemaphoreGive(lock);
  return mv;
}

void
Pad_block_touch(int pin, bool blocked)
{
  if (!init() || !valid_pin(pin)) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  if (blocked) {
    blocked_mask |= 1u << pin;
  } else {
    blocked_mask &= ~(1u << pin);
  }
  apply_touch();
  xSemaphoreGive(lock);
}
