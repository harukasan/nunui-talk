#ifndef NUNUI_GATEWAY_CORE_DEFINED_H_
#define NUNUI_GATEWAY_CORE_DEFINED_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// What the nui and the gateway (gateway/ in this repository) both make from the
// key they share, so that it never has to be sent.
#define NUNUI_GATEWAY_KEY_LEN 32
#define NUNUI_GATEWAY_PASSWORD_LEN 32

// Reads the 64 hexadecimal digits that the settings have. false if they are not.
bool nunui_gateway_key_parse(const char *hex, size_t len, uint8_t *key);

// The password of the gateway's access point: 32 hexadecimal digits and a NUL.
bool nunui_gateway_password(const uint8_t *key, const char *ssid, char *password);

// The key of the ESP-NOW messages between the two (NUNUI_ESPNOW_KEY_LEN bytes).
bool nunui_gateway_espnow_key(const uint8_t *key, uint8_t *espnow_key);

// The hello that the gateway broadcasts, so that the nui finds it. docs/espnow.md
// describes it.
#define NUNUI_GATEWAY_HELLO_MAX 70

typedef struct {
  bool relaying;     // the access point is up, and the computer relays
  bool takes_voice;  // the computer can say what the nui says
  uint8_t channel;   // of the access point
  uint8_t mac[6];    // the sender's, for ESP-NOW
  uint32_t number;   // one more for each hello
  char ssid[33];
} nunui_gateway_hello_t;

// Returns the length, or 0 if hello has no ssid or the HMAC fails.
size_t nunui_gateway_hello_write(const uint8_t *key, const nunui_gateway_hello_t *hello, uint8_t *data);

// Whether data looks like a hello. Anybody can make one that does.
bool nunui_gateway_is_hello(const uint8_t *data, size_t len);

// Whether data, which came from the address sender, is a hello made with the same key.
bool nunui_gateway_hello_read(const uint8_t *key, const uint8_t *sender, const uint8_t *data, size_t len,
                              nunui_gateway_hello_t *hello);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_GATEWAY_CORE_DEFINED_H_ */
