#ifndef NUNUI_I2C_BENCH_DEFINED_H_
#define NUNUI_I2C_BENCH_DEFINED_H_

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define I2C_BENCH_MAX_SAMPLES 500

typedef enum {
  I2C_BENCH_DIRECT = 0, // ESP-IDF's driver, with the device kept on the bus
  I2C_BENCH_PORT   = 1, // PicoRuby's port, as I2C#read calls it
} i2c_bench_path_t;

typedef struct {
  int count;
  int errors;
  // In CPU cycles.
  uint32_t min, median, p90, max, mean;
} i2c_bench_result_t;

// Creates the bus of I2C1 again, with the driver's own data in the internal
// RAM or where ESP-IDF puts it by default. Returns 0 on success.
int I2CBench_setup(bool internal, int sda_pin, int scl_pin);
// Where the bus went: how many of the blocks the driver allocated for it are
// in the PSRAM and how many in the internal RAM.
void I2CBench_placement(int *external, int *internal);

// Forgets the samples.
void I2CBench_reset(void);
// Reads 6 bytes of acceleration once by the path, and keeps the time as a sample.
void I2CBench_once(i2c_bench_path_t path);
// The same in a C loop, so that no Ruby runs in between.
void I2CBench_loop(i2c_bench_path_t path, int count);
// What runs between start and stop is a sample.
void I2CBench_start(void);
void I2CBench_stop(void);

i2c_bench_result_t I2CBench_result(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_I2C_BENCH_DEFINED_H_ */
