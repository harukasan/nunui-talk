#ifndef NUNUI_GATEWAY_DEFINED_H_
#define NUNUI_GATEWAY_DEFINED_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  const char *version;
  const char *reset_reason; // why the AtomS3U started the last time
  uint8_t mac[6];           // of the Wi-Fi station
  // Internal RAM in bytes: free now, the least that was ever free, and the
  // largest piece that can be allocated.
  uint32_t free_heap;
  uint32_t min_free_heap;
  uint32_t largest_block;
} gateway_status_t;

// Makes the two serial ports, and puts stdin and stdout on the first. Called
// once, from app_main.
void Gateway_start_usb(void);

// Writes to the console in one piece, when the computer reads fast enough.
void Gateway_write_line(const char *line, size_t length);

void Gateway_get_status(gateway_status_t *status);

// Restarts, into the bootloader that esptool talks to if asked. Does not return.
void Gateway_restart(bool bootloader);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_GATEWAY_DEFINED_H_ */
