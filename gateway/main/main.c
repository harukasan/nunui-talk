#include "nunui_gateway.h"
#include "picoruby-esp32.h"

void app_main(void)
{
  // First, so that R2P2 finds its console on USB.
  Gateway_start_usb();

  picoruby_esp32();
}
