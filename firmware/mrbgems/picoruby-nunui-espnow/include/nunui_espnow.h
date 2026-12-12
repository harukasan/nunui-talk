#ifndef NUNUI_ESPNOW_DEFINED_H_
#define NUNUI_ESPNOW_DEFINED_H_

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

#define NUNUI_ESPNOW_MAC_LEN 6
#define NUNUI_ESPNOW_KEY_LEN 16
// ESP-NOW v2 (ESP-IDF 5.4 and later) sends up to 1470 bytes at once.
#define NUNUI_ESPNOW_MAX_DATA 1470

// ESP-NOW runs on the station's Wi-Fi channel, so Wi-Fi must have started
// (connected to the access point). Returns 0, or a negative value on error.
int ESPNow_start(void);
// With key (NUNUI_ESPNOW_KEY_LEN bytes), what goes to and comes from the peer
// is encrypted. Broadcast cannot be. Adding a peer again replaces it.
int ESPNow_add_peer(const uint8_t *mac, const uint8_t *key);
int ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len);
// Copies the oldest message into data (NUNUI_ESPNOW_MAX_DATA bytes) and its
// sender into mac, and whether it was broadcast. Returns its length, or -1 if
// none has come.
int ESPNow_receive(uint8_t *mac, uint8_t *data, bool *broadcast);
// Messages dropped because they came faster than Ruby took them.
uint32_t ESPNow_dropped(void);
int ESPNow_own_mac(uint8_t *mac);
// The Wi-Fi channel, which both sides must share. 0 if unknown.
int ESPNow_channel(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_ESPNOW_DEFINED_H_ */
