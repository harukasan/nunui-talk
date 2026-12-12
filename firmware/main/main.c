#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "picoruby-esp32.h"

static const char *TAG = "nunui";

// LINE_R (the right hand) is driven by the SN74LVC4245A. Keep it disconnected
// until Ruby decides what is attached: OE# high (Hi-Z) and DATA low.
#define EQUIP_DATA_GPIO GPIO_NUM_4
#define EQUIP_OE_N_GPIO GPIO_NUM_5

// The M5PM1 power management IC of the Stamp-S3Bat, on its internal I2C bus.
// The registers follow the m5stack/M5PM1 library and its datasheet.
#define PM1_SDA_GPIO GPIO_NUM_48
#define PM1_SCL_GPIO GPIO_NUM_47
#define PM1_ADDR 0x6E
#define PM1_TIMEOUT_MS 50

#define PM1_REG_ID 0x00
#define PM1_REG_HOLD_CFG 0x07
#define PM1_REG_GPIO_MODE 0x10
#define PM1_REG_GPIO_OUT 0x11
#define PM1_REG_GPIO_DRV 0x13
#define PM1_REG_GPIO_PUPD0 0x14
#define PM1_REG_GPIO_FUNC0 0x16
// What the ADCs measure on the Stamp-S3Bat (schematic S015): VIN is the 5V_IN pin,
// which the nunui board leaves open, and 5VINOUT is USB VBUS, not EXT_5V_OUT.
// No ADC sees the boost output.
#define PM1_REG_VBAT 0x22
#define PM1_REG_VIN 0x24
#define PM1_REG_5VINOUT 0x26

// PM1 GPIO1 enables the 5V boost (EXT_5V_OUT), which powers the ATMC071 amplifier
// and the level shifter for LINE_R. It is off after power-on.
#define PM1_GPIO_5VOUT_EN 1

static i2c_master_dev_handle_t pm1;

static void
disconnect_line_r(void)
{
  gpio_set_level(EQUIP_OE_N_GPIO, 1);
  gpio_set_level(EQUIP_DATA_GPIO, 0);
  gpio_config_t conf = {
    .pin_bit_mask = (1ULL << EQUIP_DATA_GPIO) | (1ULL << EQUIP_OE_N_GPIO),
    .mode = GPIO_MODE_OUTPUT,
  };
  gpio_config(&conf);
  gpio_set_level(EQUIP_OE_N_GPIO, 1);
  gpio_set_level(EQUIP_DATA_GPIO, 0);
}

// The PM1 firmware is slow to respond, so leave a gap after every transfer.
static esp_err_t
pm1_read(uint8_t reg, uint8_t *buf, size_t len)
{
  esp_err_t err = i2c_master_transmit_receive(pm1, &reg, 1, buf, len, PM1_TIMEOUT_MS);
  vTaskDelay(pdMS_TO_TICKS(1));
  return err;
}

static esp_err_t
pm1_update(uint8_t reg, uint8_t mask, uint8_t value)
{
  uint8_t current;
  esp_err_t err = pm1_read(reg, &current, 1);
  if (err != ESP_OK) return err;
  uint8_t data[2] = { reg, (uint8_t)((current & ~mask) | (value & mask)) };
  err = i2c_master_transmit(pm1, data, sizeof(data), PM1_TIMEOUT_MS);
  vTaskDelay(pdMS_TO_TICKS(1));
  return err;
}

// Voltages are 16-bit little-endian in mV. Returns -1 on error.
static int
pm1_read_mv(uint8_t reg)
{
  uint8_t buf[2];
  if (pm1_read(reg, buf, sizeof(buf)) != ESP_OK) return -1;
  return buf[0] | (buf[1] << 8);
}

static esp_err_t
enable_5v_out(void)
{
  const uint8_t bit = 1 << PM1_GPIO_5VOUT_EN;
  const uint8_t two_bits = 0x3 << (PM1_GPIO_5VOUT_EN * 2);
  esp_err_t err;
  // GPIO function, no pull, output high, push-pull (the default is open-drain), then output mode.
  if ((err = pm1_update(PM1_REG_GPIO_FUNC0, two_bits, 0)) != ESP_OK) return err;
  if ((err = pm1_update(PM1_REG_GPIO_PUPD0, two_bits, 0)) != ESP_OK) return err;
  if ((err = pm1_update(PM1_REG_GPIO_OUT, bit, bit)) != ESP_OK) return err;
  if ((err = pm1_update(PM1_REG_GPIO_DRV, bit, 0)) != ESP_OK) return err;
  if ((err = pm1_update(PM1_REG_GPIO_MODE, bit, bit)) != ESP_OK) return err;
  // Do not hold GPIO1 through power-off, or 5V stays on while the ESP32 is off.
  return pm1_update(PM1_REG_HOLD_CFG, bit, 0);
}

// Turns on 5V_OUT as early as possible: the ATMC071 needs VA (5V) >= VD (3.3V).
static void
setup_power(void)
{
  i2c_master_bus_handle_t bus;
  i2c_master_bus_config_t bus_conf = {
    .i2c_port = I2C_NUM_0,
    .sda_io_num = PM1_SDA_GPIO,
    .scl_io_num = PM1_SCL_GPIO,
    .clk_source = I2C_CLK_SRC_DEFAULT,
    .glitch_ignore_cnt = 7,
    .flags.enable_internal_pullup = true,
  };
  if (i2c_new_master_bus(&bus_conf, &bus) != ESP_OK) {
    ESP_LOGE(TAG, "pm1: cannot open I2C0");
    return;
  }

  // If the PM1 is sleeping, the first transfer only wakes it up and fails.
  i2c_master_probe(bus, PM1_ADDR, PM1_TIMEOUT_MS);
  vTaskDelay(pdMS_TO_TICKS(10));

  i2c_device_config_t dev_conf = {
    .dev_addr_length = I2C_ADDR_BIT_LEN_7,
    .device_address = PM1_ADDR,
    .scl_speed_hz = 100000,
  };
  if (i2c_master_bus_add_device(bus, &dev_conf, &pm1) != ESP_OK) {
    ESP_LOGE(TAG, "pm1: cannot add the device");
    i2c_del_master_bus(bus);
    return;
  }

  uint8_t id[2];
  if (pm1_read(PM1_REG_ID, id, sizeof(id)) == ESP_OK) {
    ESP_LOGI(TAG, "pm1: id=0x%02x model=0x%02x", id[0], id[1]);
  } else {
    ESP_LOGE(TAG, "pm1: no response");
  }

  esp_err_t err = enable_5v_out();
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "pm1: cannot enable 5V_OUT (%s)", esp_err_to_name(err));
  }
  vTaskDelay(pdMS_TO_TICKS(10));

  int usb = pm1_read_mv(PM1_REG_5VINOUT);
  int vbat = pm1_read_mv(PM1_REG_VBAT);
  int vin = pm1_read_mv(PM1_REG_VIN);
  ESP_LOGI(TAG, "pm1: usb=%dmV vbat=%dmV 5v_in=%dmV", usb, vbat, vin);

  // Release I2C0 so that Ruby's I2C can open it again.
  i2c_master_bus_rm_device(pm1);
  i2c_del_master_bus(bus);
}

void app_main(void)
{
#if CONFIG_NUNUI_MAIN_BOARD
  disconnect_line_r();
  setup_power();
#endif

  picoruby_esp32();
}
