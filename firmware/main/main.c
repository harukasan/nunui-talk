#include "driver/gpio.h"
#include "picoruby-esp32.h"

// M5Capsule turns itself off on battery unless this pin is held high.
#define POWER_HOLD_GPIO GPIO_NUM_46

void app_main(void)
{
  gpio_reset_pin(POWER_HOLD_GPIO);
  gpio_set_direction(POWER_HOLD_GPIO, GPIO_MODE_OUTPUT);
  gpio_set_level(POWER_HOLD_GPIO, 1);

  picoruby_esp32();
}
