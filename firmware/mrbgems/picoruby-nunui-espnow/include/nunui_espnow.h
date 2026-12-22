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
// Messages to and from a peer with a key end with this much of an
// HMAC-SHA256 of the rest, so that they are known to come from the key's
// holder even if ESP-NOW passes on a plain frame with the peer's address.
#define NUNUI_ESPNOW_TAG_LEN 16

typedef struct {
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  // From a peer added with a key, and its tag checked. The tag is not in data.
  bool secure;
  int len;
  uint8_t data[];
} nunui_espnow_message_t;

// ESP-NOW runs on the station's Wi-Fi channel, so Wi-Fi must have started
// (connected to the access point). Returns 0, or a negative value on error.
int ESPNow_start(void);
// With key (NUNUI_ESPNOW_KEY_LEN bytes), what goes to and comes from the peer
// is encrypted and tagged. Broadcast cannot be. Adding a peer again replaces it.
int ESPNow_add_peer(const uint8_t *mac, const uint8_t *key);
// Returns 0, or a negative value: -3 if data is too long.
int ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len);
// The oldest message, or NULL if none has come. It stays the oldest until
// ESPNow_pop, so that a caller that fails while copying it does not lose it.
// A message from a peer with a key whose tag does not check is dropped.
const nunui_espnow_message_t *ESPNow_peek(void);
void ESPNow_pop(void);
// Whether the last send arrived: 1 if the peer acknowledged it (broadcast
// always counts as arrived), -1 if not, and 0 while the result has not come.
int ESPNow_delivery(void);
// Messages dropped because they came faster than they were taken.
uint32_t ESPNow_dropped(void);
// Messages from a peer with a key that were dropped as their tag did not check.
uint32_t ESPNow_rejected(void);
int ESPNow_own_mac(uint8_t *mac);
// The Wi-Fi channel, which both sides must share. 0 if unknown.
int ESPNow_channel(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_ESPNOW_DEFINED_H_ */
