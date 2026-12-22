// For the host test: the GPIO matrix routing does nothing there.
#pragma once
#include <stdbool.h>
#include <stdint.h>
static inline void esp_rom_gpio_connect_out_signal(uint32_t gpio, uint32_t signal, bool out_inv, bool oen_inv)
{
  (void)gpio, (void)signal, (void)out_inv, (void)oen_inv;
}
static inline void esp_rom_gpio_connect_in_signal(uint32_t gpio, uint32_t signal, bool inv)
{
  (void)gpio, (void)signal, (void)inv;
}
