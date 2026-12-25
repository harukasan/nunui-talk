// Between the C files of this component. What Ruby uses is in nunui_gateway.h.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "tinyusb_cdc_acm.h"

// Posted by ether.c to the default event loop, where relay.c acts on them.
ESP_EVENT_DECLARE_BASE(NUNUI_ETHER_EVENT);
enum {
  NUNUI_ETHER_UP,   // the computer relays: frames follow
  NUNUI_ETHER_DOWN, // it has closed the port, or was unplugged
};

// Callbacks of the Ethernet port, called in TinyUSB's task.
void ether_on_receive(int port, cdcacm_event_t *event);
void ether_on_line_state(int port, cdcacm_event_t *event);

// Makes the network interface on the port. Its address comes from passt.
esp_netif_t *ether_create_netif(void);

typedef struct {
  uint32_t received;
  uint32_t sent;
  uint32_t receive_dropped; // no memory, or not up
  uint32_t send_dropped;    // the computer did not read fast enough, or not up
  uint32_t out_of_step;     // times that a length made no sense
} ether_counts_t;

void ether_get_counts(ether_counts_t *counts);

// Makes the network interfaces and the event handlers. Wi-Fi itself starts
// with the first Gateway_scan or Gateway_start.
esp_err_t relay_init(void);
// Whether the access point is up.
bool relay_is_up(void);

// Sends the hellos from now on, with these. ESP-NOW must have started.
esp_err_t hello_start(const uint8_t *key, const char *ssid, uint8_t channel);
