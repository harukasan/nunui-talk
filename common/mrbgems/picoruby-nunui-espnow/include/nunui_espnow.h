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
// Peers with a key that a code may add. ESP-NOW takes 7 by default
// (CONFIG_ESP_WIFI_ESPNOW_MAX_ENCRYPT_NUM), and one is the relay board's or the
// gateway's that gets the voice.
#define NUNUI_ESPNOW_MAX_KEYED 6
#define NUNUI_ESPNOW_MAX_HEARD 20
// Messages between the nui and the relay board or the gateway begin with this.
// They never go to a code, whoever they come from.
#define NUNUI_ESPNOW_OWN_PREFIX "nunui-"

// There are two users: the firmware's own (the voice for the relay board or the
// gateway), from ESPNow_start on, and the code from the server, between
// ESPNow_open and ESPNow_close. Each has its own peers and messages, so that
// neither takes the other's. Only the gateway may be a peer of both.
// All functions are for the Ruby task only, and none waits, so that
// the tasks of PicoRuby need no lock around them.

typedef struct nunui_espnow_message {
  struct nunui_espnow_message *next;
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  // From a peer added with a key, and its tag checked. The tag is not in data.
  bool secure;
  int8_t rssi;    // dBm
  uint32_t at_ms; // when it came, on Machine.board_millis's clock
  int len;
  uint8_t data[];
} nunui_espnow_message_t;

typedef struct {
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  int8_t rssi;
  uint32_t at_ms;
} nunui_espnow_heard_t;

// ESP-NOW runs on the station's Wi-Fi channel, so Wi-Fi must have started
// (connected to the access point). Both return 0, or a negative value on
// error, and do nothing when done already.
int ESPNow_start(void);
int ESPNow_open(void);
// Forgets the code's peers and messages, and ends ESP-NOW unless the firmware
// uses it itself.
void ESPNow_close(void);
// Whether ESP-NOW runs and the station is connected.
bool ESPNow_active(void);
// For a device whose station never connects, and which chooses the channel
// itself: from now on, ESPNow_active does not ask for a connection.
void ESPNow_without_connection(void);

// With key (NUNUI_ESPNOW_KEY_LEN bytes), what goes to and comes from the peer
// is encrypted and tagged. Adding a peer again replaces it. own is for the
// firmware's. Broadcast needs no adding, and cannot have a key.
// Returns 0, or a negative value: -3 if there are too many peers (with a key),
// and -4 if a code asks for the firmware's own peer.
int ESPNow_add_peer(const uint8_t *mac, const uint8_t *key, bool own);
// Removes a peer that the code added. Returns whether there was one.
bool ESPNow_del_peer(const uint8_t *mac);

// Listens on each channel for the hello of a gateway (gateway/ in this
// repository) that has the same key and relays now, and remembers it. For the
// time before the station connects: Wi-Fi must be initialized, and neither the
// firmware nor a code may use ESP-NOW yet. Takes up to 3 seconds. Fills ssid (33
// bytes) and password (33 bytes) of its access point. Returns whether there is one.
bool ESPNow_find_gateway(const uint8_t *key, char *ssid, char *password);
// Whether the station is connected to the access point of the gateway that was
// found last. ESP-NOW need not run.
bool ESPNow_on_gateway(void);
// Whether, besides, its computer can say what the nui says. As of when it was
// found.
bool ESPNow_gateway_takes_voice(void);
// Adds the gateway that was found last as a peer of the code, or with own, of
// the firmware, while the station is connected to its access point. The code can
// use the firmware's too, but not remove it. Returns 1 and fills mac, 0 when it
// is not connected to it, or a negative value as ESPNow_add_peer.
int ESPNow_add_gateway(uint8_t *mac, bool own);

// Hands the data to the radio, and gives a ticket for ESPNow_delivery.
// Returns 0, or a negative value: -3 if data is too long, -5 without the peer,
// and -6 while the result of the last send to mac has not come (at most
// a second): then try again soon.
int ESPNow_send(const uint8_t *mac, const uint8_t *data, size_t len, uint32_t *ticket);
// Whether it arrived: 1 if the peer acknowledged it (a broadcast always counts
// as arrived), -1 if not, and 0 while the result has not come.
int ESPNow_delivery(uint32_t ticket);
// Broadcasts at most NUNUI_ESPNOW_MAX_DATA bytes that nobody asks the result of.
// Unlike the others here, for any task. Whether the radio took it: not while
// the result of the last broadcast has not come.
bool ESPNow_broadcast(const uint8_t *data, size_t len);

// The oldest message for the code, or with mac, the oldest from it. With own,
// for the firmware. NULL if none has come. It stays until ESPNow_pop, so that
// a caller that fails while copying it does not lose it. A message from a peer
// with a key whose tag does not check is dropped.
const nunui_espnow_message_t *ESPNow_peek(const uint8_t *mac, bool own);
void ESPNow_pop(const nunui_espnow_message_t *message, bool own);
// The senders of the messages for the code: returns how many, at most
// NUNUI_ESPNOW_MAX_HEARD. One sender: NULL if it was not heard.
int ESPNow_heard(const nunui_espnow_heard_t **entries);
const nunui_espnow_heard_t *ESPNow_heard_from(const uint8_t *mac);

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
