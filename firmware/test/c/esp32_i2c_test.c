// Host test of PicoRuby's ESP32 I2C port (mrbgems/picoruby-i2c/ports/esp32/i2c.c)
// with patches/picoruby/0001-esp32-i2c-keep-device.patch, against fakes of the
// ESP-IDF I2C master driver that count what is added to the bus and removed.
#include <stdio.h>
#include <string.h>

#include "driver/i2c_master.h"
#include "i2c.h"

static int failures;
static int checks;

#define CHECK(cond, ...)                                                                                               \
  do {                                                                                                                 \
    checks++;                                                                                                          \
    if (!(cond)) {                                                                                                     \
      failures++;                                                                                                      \
      printf("FAIL %s:%d: ", __FILE__, __LINE__);                                                                      \
      printf(__VA_ARGS__);                                                                                             \
      printf("\n");                                                                                                    \
    }                                                                                                                  \
  } while (0)

struct i2c_master_bus_t {
  int devices; // on the bus now
};
struct i2c_master_dev_t {
  struct i2c_master_bus_t *bus;
  uint16_t addr;
  bool on_bus;
};

static struct i2c_master_bus_t buses[8];
static int bus_count;
// Devices are never freed, so that a handle used after its removal is seen.
static struct i2c_master_dev_t devices[512];
static int device_count;
static int added, removed, deleted_with_devices, transfers;
static int stale_uses; // removing a removed device, or a transfer on one, in any test
static uint16_t last_addr;
static bool fail_next_add;

// The bus I2C_gpio_init created last.
static struct i2c_master_bus_t *
current_bus(void)
{
  return &buses[bus_count - 1];
}

esp_err_t
i2c_new_master_bus(const i2c_master_bus_config_t *config, i2c_master_bus_handle_t *ret)
{
  (void)config;
  *ret = &buses[bus_count++];
  return ESP_OK;
}

esp_err_t
i2c_del_master_bus(i2c_master_bus_handle_t bus)
{
  // ESP-IDF refuses to delete a bus that still has devices.
  if (bus->devices > 0) deleted_with_devices++;
  return ESP_OK;
}

esp_err_t
i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *config,
                          i2c_master_dev_handle_t *ret)
{
  if (fail_next_add) {
    fail_next_add = false;
    return ESP_FAIL;
  }
  struct i2c_master_dev_t *dev = &devices[device_count++];
  dev->bus = bus;
  dev->addr = config->device_address;
  dev->on_bus = true;
  bus->devices++;
  added++;
  *ret = dev;
  return ESP_OK;
}

esp_err_t
i2c_master_bus_rm_device(i2c_master_dev_handle_t dev)
{
  if (!dev->on_bus) {
    stale_uses++;
    return ESP_FAIL;
  }
  dev->on_bus = false;
  dev->bus->devices--;
  removed++;
  return ESP_OK;
}

static esp_err_t
transfer(i2c_master_dev_handle_t dev)
{
  if (!dev->on_bus) stale_uses++;
  transfers++;
  last_addr = dev->addr;
  return ESP_OK;
}

esp_err_t
i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *src, size_t len, int timeout_ms)
{
  (void)src, (void)len, (void)timeout_ms;
  return transfer(dev);
}

esp_err_t
i2c_master_receive(i2c_master_dev_handle_t dev, uint8_t *dst, size_t len, int timeout_ms)
{
  (void)timeout_ms;
  memset(dst, 0, len);
  return transfer(dev);
}

esp_err_t
i2c_master_transmit_receive(i2c_master_dev_handle_t dev, const uint8_t *src, size_t src_len, uint8_t *dst,
                            size_t dst_len, int timeout_ms)
{
  (void)src, (void)src_len, (void)timeout_ms;
  memset(dst, 0, dst_len);
  return transfer(dev);
}

static void
reset_counts(void)
{
  added = removed = deleted_with_devices = transfers = 0;
}

// Reading a register: the address written without STOP, then the read.
static int
read_register(int unit, uint8_t addr, uint8_t reg, uint8_t *dst, size_t len)
{
  I2C_write_timeout_us(unit, addr, &reg, 1, true, 500000);
  return I2C_read_timeout_us(unit, addr, dst, len, false, 500000);
}

static void
test_the_same_address_adds_the_device_once(void)
{
  CHECK(I2C_gpio_init(1, 400000, 11, 10) == I2C_ERROR_NONE, "init failed");
  reset_counts();
  uint8_t data[6];
  uint8_t value = 0;
  for (int i = 0; i < 50; i++) {
    CHECK(read_register(1, 0x1D, 0x01, data, sizeof(data)) == 6, "read %d failed", i);
    CHECK(I2C_write_timeout_us(1, 0x1D, &value, 1, false, 500000) == 1, "write %d failed", i);
  }
  CHECK(added == 1 && removed == 0, "50 reads and writes to 0x1D: added %d, removed %d", added, removed);
  CHECK(transfers == 100 && last_addr == 0x1D, "transfers %d to 0x%02x", transfers, last_addr);
}

static void
test_another_address_swaps_the_device(void)
{
  CHECK(I2C_gpio_init(1, 400000, 11, 10) == I2C_ERROR_NONE, "init failed");
  reset_counts();
  uint8_t data[1];
  read_register(1, 0x1D, 0x0D, data, 1);
  read_register(1, 0x50, 0x00, data, 1);
  CHECK(last_addr == 0x50, "read went to 0x%02x", last_addr);
  read_register(1, 0x1D, 0x0D, data, 1);
  CHECK(last_addr == 0x1D, "read went to 0x%02x", last_addr);
  CHECK(added == 3 && removed == 2, "0x1D, 0x50, 0x1D: added %d, removed %d", added, removed);
  CHECK(current_bus()->devices == 1, "%d devices on the bus", current_bus()->devices);
}

// A register address held for 0x1D goes out on its own before a read of
// another device.
static void
test_a_held_write_to_another_address_goes_to_its_device(void)
{
  CHECK(I2C_gpio_init(1, 400000, 11, 10) == I2C_ERROR_NONE, "init failed");
  reset_counts();
  uint8_t reg = 0x01, data[2];
  I2C_write_timeout_us(1, 0x1D, &reg, 1, true, 500000);
  CHECK(I2C_read_timeout_us(1, 0x50, data, 2, false, 500000) == 2, "read failed");
  CHECK(transfers == 2 && last_addr == 0x50, "transfers %d, last to 0x%02x", transfers, last_addr);
  CHECK(current_bus()->devices == 1, "%d devices on the bus", current_bus()->devices);
}

static void
test_a_new_bus_removes_the_device_first(void)
{
  CHECK(I2C_gpio_init(1, 400000, 11, 10) == I2C_ERROR_NONE, "init failed");
  reset_counts();
  uint8_t data[1];
  read_register(1, 0x1D, 0x0D, data, 1);
  CHECK(I2C_gpio_init(1, 100000, 11, 10) == I2C_ERROR_NONE, "init again failed");
  CHECK(removed == 1 && deleted_with_devices == 0, "removed %d, buses deleted with devices %d", removed,
        deleted_with_devices);
  read_register(1, 0x1D, 0x0D, data, 1);
  CHECK(added == 2, "added %d after the new bus", added);
}

static void
test_a_failed_add_is_tried_again(void)
{
  CHECK(I2C_gpio_init(1, 400000, 11, 10) == I2C_ERROR_NONE, "init failed");
  reset_counts();
  uint8_t data[1];
  fail_next_add = true;
  CHECK(read_register(1, 0x1D, 0x0D, data, 1) < 0, "the read without a device did not fail");
  CHECK(read_register(1, 0x1D, 0x0D, data, 1) == 1, "the next read failed");
  CHECK(added == 1 && transfers == 1, "added %d, transfers %d", added, transfers);

  // The old device is already removed when adding the new one fails.
  fail_next_add = true;
  CHECK(read_register(1, 0x50, 0x00, data, 1) < 0, "the read without a device did not fail");
  CHECK(read_register(1, 0x1D, 0x0D, data, 1) == 1, "the read of 0x1D after it failed");
  CHECK(added == 2 && removed == 1, "added %d, removed %d", added, removed);
  CHECK(current_bus()->devices == 1, "%d devices on the bus", current_bus()->devices);
}

int
main(void)
{
  test_the_same_address_adds_the_device_once();
  test_another_address_swaps_the_device();
  test_a_held_write_to_another_address_goes_to_its_device();
  test_a_new_bus_removes_the_device_first();
  test_a_failed_add_is_tried_again();
  CHECK(stale_uses == 0, "%d uses of removed devices", stale_uses);
  printf("esp32_i2c: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
