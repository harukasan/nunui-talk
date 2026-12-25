// Host tests of picoruby-nunui-mma8451q's read.c (rake test:c), on a made-up
// I2C bus that answers with the registers set here.
#include <stdio.h>
#include <string.h>

#include "i2c.h"
#include "nunui_mma8451q.h"

#define UNIT       1
#define TIMEOUT_US 500000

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

static uint8_t registers[6]; // from OUT_X_MSB
static int write_result, read_result;
static int writes, reads;
static bool register_held;

int
I2C_write_timeout_us(int unit_num, uint8_t addr, uint8_t *src, size_t len, bool nostop, uint32_t timeout_us)
{
  writes++;
  CHECK(unit_num == UNIT && addr == 0x1D && timeout_us == TIMEOUT_US, "write to the wrong place");
  // No STOP before the read: the sensor would forget the register.
  CHECK(len == 1 && src[0] == 0x01 && nostop, "OUT_X_MSB is not held for the read");
  register_held = true;
  return write_result;
}

int
I2C_read_timeout_us(int unit_num, uint8_t addr, uint8_t *dst, size_t len, bool nostop, uint32_t timeout_us)
{
  reads++;
  CHECK(unit_num == UNIT && addr == 0x1D && timeout_us == TIMEOUT_US, "read from the wrong place");
  CHECK(len == 6 && !nostop && register_held, "not one read of the 6 output registers");
  register_held = false;
  if (read_result == 6) memcpy(dst, registers, 6);
  return read_result;
}

static void
set_axis(int axis, uint16_t raw)
{
  registers[axis * 2] = raw >> 8;
  registers[axis * 2 + 1] = raw & 0xFF;
}

static void
answer(int write, int read)
{
  write_result = write;
  read_result = read;
  writes = reads = 0;
}

// The datasheet's format, worked out without the shifts of read.c: the upper
// 14 bits are the counts, and a fraction of a mg is dropped downwards.
static int32_t
expected_mg(uint16_t raw)
{
  int32_t counts = raw / 4;
  if (counts >= 8192) counts -= 16384;
  int32_t mg = counts * 1000 / 4096;
  if (counts * 1000 % 4096 < 0) mg--;
  return mg;
}

static void
test_axes(void)
{
  int32_t xyz[3] = { 0, 0, 0 };
  answer(1, 6);
  set_axis(0, 0x4000); // 1g
  set_axis(1, 0xC000); // -1g
  set_axis(2, 0x2003); // 0.5g, with the 2 bits that do not count
  CHECK(MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) == 0, "failed");
  CHECK(xyz[0] == 1000 && xyz[1] == -1000 && xyz[2] == 500, "got %d %d %d", (int)xyz[0], (int)xyz[1], (int)xyz[2]);
  CHECK(writes == 1 && reads == 1, "%d writes and %d reads", writes, reads);

  set_axis(0, 0xFFFC); // -1 count is -0.24mg
  set_axis(1, 0x7FFC); // the most
  set_axis(2, 0x8000); // the least
  CHECK(MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) == 0, "failed");
  CHECK(xyz[0] == -1 && xyz[1] == 1999 && xyz[2] == -2000, "got %d %d %d", (int)xyz[0], (int)xyz[1], (int)xyz[2]);
}

static void
test_every_value(void)
{
  answer(1, 6);
  int wrong = 0;
  for (int raw = 0; raw <= 0xFFFF; raw++) {
    uint16_t axes[3] = { (uint16_t)raw, (uint16_t)(0xFFFF - raw), (uint16_t)(raw * 7 + 12345) };
    int32_t xyz[3];
    for (int i = 0; i < 3; i++) set_axis(i, axes[i]);
    if (MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) != 0) wrong++;
    for (int i = 0; i < 3; i++) {
      if (xyz[i] != expected_mg(axes[i])) wrong++;
    }
  }
  CHECK(wrong == 0, "%d values are wrong", wrong);
}

static void
test_failures(void)
{
  int32_t xyz[3] = { 7, 8, 9 };
  answer(-1, 6);
  CHECK(MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) < 0, "a failed write passed");
  CHECK(reads == 0, "read after a failed write");
  answer(1, -1);
  CHECK(MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) < 0, "a failed read passed");
  answer(1, 5);
  CHECK(MMA8451Q_read_mg(UNIT, TIMEOUT_US, xyz) < 0, "a short read passed");
  CHECK(xyz[0] == 7 && xyz[1] == 8 && xyz[2] == 9, "xyz changed on a failure");
}

int
main(void)
{
  test_axes();
  test_every_value();
  test_failures();
  printf("mma8451q: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
