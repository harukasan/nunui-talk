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

#define GATEWAY_STATIONS_MAX 4

typedef struct {
  char ssid[33];
  char password[65]; // "" before Gateway_start
  uint8_t espnow_key[16]; // for the peers that share the key
  int channel;       // 0 before Gateway_start or Gateway_start_radio
  bool ready;        // the access point is up
  bool failed;       // it should be, but did not take the settings
  int station_count;
  uint8_t stations[GATEWAY_STATIONS_MAX][6];
  uint32_t frames_received; // Ethernet frames from the computer
  uint32_t frames_sent;     // and to it
  uint32_t frames_dropped;
  uint32_t out_of_step;     // times that the computer's frames made no sense
} gateway_relay_t;

typedef enum {
  GATEWAY_EVENT_RELAY_UP,
  GATEWAY_EVENT_RELAY_DOWN,
  GATEWAY_EVENT_STATION_JOINED,
  GATEWAY_EVENT_STATION_LEFT,
} gateway_event_type_t;

typedef struct {
  gateway_event_type_t type;
  uint8_t mac[6]; // of the station
} gateway_event_t;

typedef struct {
  uint8_t channel;
  int8_t rssi;
} gateway_access_point_t;

// Makes the two serial ports, puts stdin and stdout on the first, and waits for
// Ethernet frames on the second. Called once, from app_main.
void Gateway_init(void);

// Writes to the console in one piece, when the computer reads fast enough.
void Gateway_write_line(const char *line, size_t length);

void Gateway_get_status(gateway_status_t *status);

// The access points nearby, one entry for each. Takes about 2 seconds. Returns
// how many, or a negative value, also while our own access point is up.
int Gateway_scan(gateway_access_point_t *found, int max);

// From now on, the access point is up whenever the computer relays. The key is
// the 64 hexadecimal digits that the nui has too, and channel is 1 to 11. Can be
// called again with others. Returns 0, -1 for a bad key or channel, or -2 when
// Wi-Fi does not start.
int Gateway_start(const char *key_hex, size_t length, int channel);

// Only turns Wi-Fi and ESP-NOW on, on the channel, for an app that does without
// the computer. Gateway_start does it too. Returns as Gateway_start.
int Gateway_start_radio(int channel);

// Whether the hellos tell the nuis that the computer says what they say.
void Gateway_take_voice(bool on);

void Gateway_get_relay(gateway_relay_t *relay);

// The oldest event that was not taken yet. false when there is none.
bool Gateway_next_event(gateway_event_t *event);

// Restarts, into the bootloader that esptool talks to if asked. Does not return.
void Gateway_restart(bool bootloader);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_GATEWAY_DEFINED_H_ */
