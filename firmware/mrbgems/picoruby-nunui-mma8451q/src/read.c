#include <stdbool.h>
#include <stddef.h>

#include "i2c.h"

#include "../include/nunui_mma8451q.h"

#define ADDRESS    0x1D
#define OUT_X_MSB  0x01

// One axis: 14 bits, left-justified, two's complement, 4096 counts per g. The
// shift rounds down, as Ruby's division does.
static int32_t
to_mg(const uint8_t *data)
{
  int32_t counts = (int16_t)(data[0] << 8 | data[1]) >> 2;
  return (counts * 1000) >> 12;
}

int
MMA8451Q_read_mg(int unit_num, uint32_t timeout_us, int32_t xyz[3])
{
  // As I2C#read does: the register is held, and goes out with the read.
  uint8_t reg = OUT_X_MSB;
  uint8_t data[6];
  if (I2C_write_timeout_us(unit_num, ADDRESS, &reg, 1, true, timeout_us) < 0) return -1;
  if (I2C_read_timeout_us(unit_num, ADDRESS, data, sizeof(data), false, timeout_us) != (int)sizeof(data)) return -1;
  for (int i = 0; i < 3; i++) xyz[i] = to_mg(data + i * 2);
  return 0;
}
