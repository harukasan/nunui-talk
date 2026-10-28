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

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_WIFI_POWER_DEFINED_H_ */
