// The part of picoruby-i2c's include/i2c.h that our gems call, so that the
// host tests run without the submodules. The tests answer the calls.
#ifndef I2C_DEFINED_H_
#define I2C_DEFINED_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

int I2C_read_timeout_us(int, uint8_t, uint8_t *, size_t, bool, uint32_t);
int I2C_write_timeout_us(int, uint8_t, uint8_t *, size_t, bool, uint32_t);

#endif /* I2C_DEFINED_H_ */
