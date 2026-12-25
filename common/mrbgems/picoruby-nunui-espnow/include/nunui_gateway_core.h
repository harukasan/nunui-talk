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

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_GATEWAY_CORE_DEFINED_H_ */
