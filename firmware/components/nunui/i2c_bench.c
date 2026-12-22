#include <stdlib.h>

#include "driver/i2c_master.h"
#include "esp_attr.h"
#include "esp_cpu.h"
#include "esp_heap_caps.h"
#include "esp_memory_utils.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "nunui_i2c_bench.h"

#define UNIT        1
#define SCL_HZ      400000
#define ADDRESS     0x1D
#define OUT_X_MSB   0x01
#define READ_BYTES  6
#define TIMEOUT_MS  500

// PicoRuby's port (mrbgems/picoruby-i2c/ports/esp32/i2c.c).
int I2C_gpio_init(int unit_num, uint32_t frequency, int8_t sda_pin, int8_t scl_pin);
int I2C_read_timeout_us(int unit_num, uint8_t addr, uint8_t *dst, size_t len, bool nostop, uint32_t timeout_us);
int I2C_write_timeout_us(int unit_num, uint8_t addr, uint8_t *src, size_t len, bool nostop, uint32_t timeout_us);

static uint32_t samples[I2C_BENCH_MAX_SAMPLES];
static int sample_count = 0;
static int error_count = 0;
static uint32_t started_at = 0;
static i2c_master_dev_handle_t device = NULL;

// --- Where the I2C driver's data goes ---
//
// The driver allocates with MALLOC_CAP_DEFAULT alone, and the linker sends
// those calls here (--wrap in CMakeLists.txt), so that one firmware can try
// both places without a change to ESP-IDF.

static volatile TaskHandle_t internal_task = NULL; // its blocks go to the internal RAM
static volatile TaskHandle_t counted_task = NULL;  // its blocks are counted
static int external_blocks = 0;
static int internal_blocks = 0;

void *__real_heap_caps_malloc(size_t size, uint32_t caps);
void *__real_heap_caps_calloc(size_t n, size_t size, uint32_t caps);

static inline __attribute__((always_inline)) uint32_t
place(uint32_t caps)
{
  if (caps == MALLOC_CAP_DEFAULT && internal_task != NULL && internal_task == xTaskGetCurrentTaskHandle()) {
    return MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT;
  }
  return caps;
}

static inline __attribute__((always_inline)) void
count_block(void *block, uint32_t caps)
{
  if (block == NULL || caps != MALLOC_CAP_DEFAULT) return;
  if (counted_task == NULL || counted_task != xTaskGetCurrentTaskHandle()) return;
  if (esp_ptr_external_ram(block)) {
    external_blocks++;
  } else {
    internal_blocks++;
  }
}

void *IRAM_ATTR
__wrap_heap_caps_malloc(size_t size, uint32_t caps)
{
  void *block = __real_heap_caps_malloc(size, place(caps));
  count_block(block, caps);
  return block;
}

void *IRAM_ATTR
__wrap_heap_caps_calloc(size_t n, size_t size, uint32_t caps)
{
  void *block = __real_heap_caps_calloc(n, size, place(caps));
  count_block(block, caps);
  return block;
}

// --- The reads ---

static void
drop_device(void)
{
  if (device == NULL) return;
  i2c_master_bus_rm_device(device);
  device = NULL;
}

static bool
keep_device(void)
{
  if (device != NULL) return true;
  i2c_master_bus_handle_t bus;
  if (i2c_master_get_bus_handle(UNIT, &bus) != ESP_OK) return false;
  const i2c_device_config_t config = {
    .dev_addr_length = I2C_ADDR_BIT_LEN_7,
    .device_address = ADDRESS,
    .scl_speed_hz = SCL_HZ,
  };
  return i2c_master_bus_add_device(bus, &config, &device) == ESP_OK;
}

int
I2CBench_setup(bool internal, int sda_pin, int scl_pin)
{
  // The port can not delete a bus that still has a device.
  drop_device();
  external_blocks = 0;
  internal_blocks = 0;
  internal_task = internal ? xTaskGetCurrentTaskHandle() : NULL;
  counted_task = xTaskGetCurrentTaskHandle();
  int ret = I2C_gpio_init(UNIT, SCL_HZ, (int8_t)sda_pin, (int8_t)scl_pin);
  counted_task = NULL;
  I2CBench_reset();
  return ret == 0 ? 0 : -1;
}

void
I2CBench_placement(int *external, int *internal)
{
  *external = external_blocks;
  *internal = internal_blocks;
}

void
I2CBench_reset(void)
{
  sample_count = 0;
  error_count = 0;
}

static void
add_sample(uint32_t cycles)
{
  if (sample_count < I2C_BENCH_MAX_SAMPLES) samples[sample_count++] = cycles;
}

static bool
read_direct(uint8_t *data)
{
  const uint8_t reg = OUT_X_MSB;
  return i2c_master_transmit_receive(device, &reg, 1, data, READ_BYTES, TIMEOUT_MS) == ESP_OK;
}

static bool
read_port(uint8_t *data)
{
  uint8_t reg = OUT_X_MSB;
  I2C_write_timeout_us(UNIT, ADDRESS, &reg, 1, true, TIMEOUT_MS * 1000);
  return I2C_read_timeout_us(UNIT, ADDRESS, data, READ_BYTES, false, TIMEOUT_MS * 1000) == READ_BYTES;
}

void
I2CBench_once(i2c_bench_path_t path)
{
  uint8_t data[READ_BYTES];
  bool ok;
  // The device is on the bus only for the direct reads, outside of the time.
  if (path == I2C_BENCH_DIRECT) {
    if (!keep_device()) {
      error_count++;
      return;
    }
  } else {
    drop_device();
  }
  uint32_t t0 = esp_cpu_get_cycle_count();
  ok = path == I2C_BENCH_DIRECT ? read_direct(data) : read_port(data);
  uint32_t t1 = esp_cpu_get_cycle_count();
  if (ok) {
    add_sample(t1 - t0);
  } else {
    error_count++;
  }
}

void
I2CBench_loop(i2c_bench_path_t path, int count)
{
  for (int i = 0; i < count; i++) I2CBench_once(path);
}

void
I2CBench_start(void)
{
  started_at = esp_cpu_get_cycle_count();
}

void
I2CBench_stop(void)
{
  add_sample(esp_cpu_get_cycle_count() - started_at);
}

static int
compare(const void *a, const void *b)
{
  uint32_t x = *(const uint32_t *)a;
  uint32_t y = *(const uint32_t *)b;
  return (x > y) - (x < y);
}

i2c_bench_result_t
I2CBench_result(void)
{
  i2c_bench_result_t r = { .count = sample_count, .errors = error_count };
  if (sample_count == 0) return r;
  qsort(samples, sample_count, sizeof(samples[0]), compare);
  uint64_t sum = 0;
  for (int i = 0; i < sample_count; i++) sum += samples[i];
  r.min = samples[0];
  r.median = samples[sample_count / 2];
  r.p90 = samples[sample_count * 9 / 10];
  r.max = samples[sample_count - 1];
  r.mean = (uint32_t)(sum / sample_count);
  return r;
}
