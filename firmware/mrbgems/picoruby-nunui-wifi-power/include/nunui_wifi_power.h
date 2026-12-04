#ifndef NUNUI_WIFI_POWER_DEFINED_H_
#define NUNUI_WIFI_POWER_DEFINED_H_

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// With power save, the station sleeps between the access point's beacons
// (102.4ms apart), and each packet from the server waits for the next one.
// Returns 0 on success, or a negative value if Wi-Fi has not started.
int WiFiPower_set_save(bool save);

// Connects again whenever the access point is lost, with what the station was
// last connected with: at once, then after 1s, 2s, 4s, 8s, and every 10s.
// To be called after the first connection, as wifi_connect retries by itself.
// Returns 0 on success, or a negative value if Wi-Fi has not started.
int WiFiPower_keep_connected(void);

// True from the loss of the access point until the station has an address
// again. Unlike esp_wifi_sta_get_ap_info, it logs nothing while it is lost.
bool WiFiPower_lost(void);

// How many times the station got an address again after it lost the access point.
int WiFiPower_reconnects(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_WIFI_POWER_DEFINED_H_ */
