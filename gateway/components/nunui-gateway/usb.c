// The AtomS3U's USB: two serial ports by TinyUSB. The first is the console, and
// the second carries Ethernet frames (ether.c).
#include <stdio.h>
#include <unistd.h>

#include "esp_check.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/usb_serial_jtag_ll.h"
#include "soc/rtc_cntl_reg.h"
#include "tinyusb.h"
#include "tinyusb_cdc_acm.h"
#include "tinyusb_console.h"
#include "tinyusb_default_config.h"
#include "tusb.h"
#include "vfs_tinyusb.h"

#include "gateway_internal.h"
#include "nunui_gateway.h"

#define CDC_CONSOLE  TINYUSB_CDC_ACM_0
#define CDC_ETHERNET TINYUSB_CDC_ACM_1

static void
start_usb(void)
{
  const tinyusb_config_t config = TINYUSB_DEFAULT_CONFIG();
  ESP_ERROR_CHECK(tinyusb_driver_install(&config));
  const tinyusb_config_cdcacm_t console = { .cdc_port = CDC_CONSOLE };
  ESP_ERROR_CHECK(tinyusb_cdcacm_init(&console));
  const tinyusb_config_cdcacm_t ethernet = {
    .cdc_port = CDC_ETHERNET,
    .callback_rx = ether_on_receive,
    .callback_line_state_changed = ether_on_line_state,
  };
  ESP_ERROR_CHECK(tinyusb_cdcacm_init(&ethernet));

  // stdin, stdout and the log of all tasks started from here on.
  ESP_ERROR_CHECK(tinyusb_console_init(CDC_CONSOLE));
  // As R2P2 does with the ports it knows, so that binary data passes unchanged.
  esp_vfs_tusb_cdc_set_rx_line_endings(ESP_LINE_ENDINGS_LF);
  esp_vfs_tusb_cdc_set_tx_line_endings(ESP_LINE_ENDINGS_LF);
}

void
Gateway_init(void)
{
  // The event loop first, as opening the Ethernet port posts to it.
  ESP_ERROR_CHECK(relay_init());
  start_usb();
}

// One write at a time holds the port's lock, so that a log of another task
// cannot get into the line, as it can between the pieces that stdout makes.
void
Gateway_write_line(const char *line, size_t length)
{
  fflush(stdout);
  int fd = fileno(stdout);
  int waits = 0;
  while (length > 0) {
    ssize_t written = write(fd, line, length);
    if (written > 0) {
      line += written;
      length -= written;
      waits = 0;
    } else {
      // The computer has the port open but does not read it.
      if (++waits > 20) return;
      vTaskDelay(pdMS_TO_TICKS(10));
    }
  }
}

void
Gateway_restart(bool bootloader)
{
  // What was just written is still on its way to the computer.
  vTaskDelay(pdMS_TO_TICKS(100));
  // esp_restart does it too, but takes a moment, in which the computer would
  // already see the port of the bootloader.
  esp_wifi_stop();
  // Only unplugs. tinyusb_driver_uninstall would delete the locks that logs
  // still take on their way to the console, and esp_restart logs too.
  tud_disconnect();
  vTaskDelay(pdMS_TO_TICKS(50));
  if (bootloader) {
    // The ROM talks over USB Serial/JTAG. Which of the two has the USB pins is
    // kept over a restart, so give them back.
    usb_serial_jtag_ll_phy_enable_external(false);
    usb_serial_jtag_ll_phy_enable_pad(true);
    // esptool clears this bit after it has written the flash.
    REG_WRITE(RTC_CNTL_OPTION1_REG, RTC_CNTL_FORCE_DOWNLOAD_BOOT);
  }
  esp_restart();
}
