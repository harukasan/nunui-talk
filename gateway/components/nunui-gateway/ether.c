// A network interface on the second USB serial port. "4 bytes of length, big
// endian, then the Ethernet frame" both ways, as gateway/README.md describes.
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_netif_net_stack.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "lwip/esp_netif_net_stack.h"
#include "tusb.h"

#include "gateway_internal.h"

ESP_EVENT_DEFINE_BASE(NUNUI_ETHER_EVENT);

#define PORT TINYUSB_CDC_ACM_1
#define HEADER 4
#define FRAME_MIN 14
#define FRAME_MAX 1600
// Received frames that lwIP has not finished with. More would take the memory
// that Wi-Fi needs to send them on; TCP sends the dropped ones again.
#define IN_FLIGHT_MAX 16

static const char *TAG = "nunui_ether";

static esp_netif_t *ether_netif = NULL;
// Written in TinyUSB's task, and read in lwIP's too.
static volatile bool up = false;
static atomic_int in_flight = 0;
static ether_counts_t counts;
static SemaphoreHandle_t room = NULL;

// The frame being received. Only TinyUSB's task touches these.
static enum { WAIT_START, IN_HEADER, IN_FRAME, OUT_OF_STEP } state = WAIT_START;
static uint8_t header[HEADER];
static size_t have;      // of the header or the frame
static size_t length;    // of the frame
static uint8_t *frame;   // NULL: read past it

static void
receive_from_start(void)
{
  if (frame) {
    free(frame);
    frame = NULL;
    atomic_fetch_sub(&in_flight, 1);
  }
  have = 0;
  state = WAIT_START;
}

static void
set_up(bool now_up)
{
  if (up == now_up) return;
  up = now_up;
  // The loop is full only if something in it hangs, and then nothing works.
  if (esp_event_post(NUNUI_ETHER_EVENT, now_up ? NUNUI_ETHER_UP : NUNUI_ETHER_DOWN, NULL, 0, pdMS_TO_TICKS(500)) != ESP_OK) {
    ESP_LOGE(TAG, "the event loop is full");
  }
}

// The computer opened the port (DTR rises) or closed it. Opening it again is
// how the computer starts over, so this forgets all that is under way.
void
ether_on_line_state(int port, cdcacm_event_t *event)
{
  set_up(false);
  receive_from_start();
  tud_cdc_n_read_flush(PORT);
  tud_cdc_n_write_clear(PORT);
}

// Diagnostics, not for main: how long the nui takes to answer a SYN,ACK, seen
// from here. It has no Ruby in it, only Wi-Fi and lwIP.
static volatile int64_t syn_at;
static volatile uint16_t syn_port;

static void
diag_syn(const uint8_t *f, size_t size, bool from_computer)
{
  if (size < 54 || f[12] != 0x08 || f[13] != 0 || f[23] != 6) return;
  const uint8_t *tcp = f + 14 + (f[14] & 0x0f) * 4;
  if (tcp + 14 > f + size) return;
  if (from_computer) {
    if ((tcp[13] & 0x12) != 0x12) return;
    syn_port = tcp[2] << 8 | tcp[3];
    syn_at = esp_timer_get_time();
  } else if (syn_at && !(tcp[13] & 0x02) && (tcp[0] << 8 | tcp[1]) == syn_port) {
    ESP_LOGW("diag", "syn %u us", (unsigned)(esp_timer_get_time() - syn_at));
    syn_at = 0;
  }
}

// The header is complete.
static void
on_header(void)
{
  length = ((uint32_t)header[0] << 24) | ((uint32_t)header[1] << 16) | ((uint32_t)header[2] << 8) | header[3];
  have = 0;
  if (length == 0) {
    // The start mark. set_up comes first for the computer that sends it twice.
    state = IN_HEADER;
    set_up(true);
    return;
  }
  if (state == WAIT_START || length < FRAME_MIN || length > FRAME_MAX) {
    // Wait for the computer to notice, which opens the port again.
    counts.out_of_step++;
    state = OUT_OF_STEP;
    set_up(false);
    return;
  }
  state = IN_FRAME;
  if (atomic_load(&in_flight) < IN_FLIGHT_MAX && (frame = malloc(length))) {
    atomic_fetch_add(&in_flight, 1);
  } else {
    counts.receive_dropped++;
  }
}

static void
on_frame(void)
{
  uint8_t *whole = frame;
  frame = NULL;
  have = 0;
  state = IN_HEADER;
  if (!whole) return;
  counts.received++;
  diag_syn(whole, length, true);
  // From here lwIP owns it, also when this fails: free_frame gets it back.
  esp_netif_receive(ether_netif, whole, length, whole);
}

void
ether_on_receive(int port, cdcacm_event_t *event)
{
  uint8_t skipped[64];
  while (tud_cdc_n_available(PORT)) {
    if (state == OUT_OF_STEP) {
      tud_cdc_n_read_flush(PORT);
    } else if (state == IN_FRAME) {
      size_t left = length - have;
      have += frame ? tud_cdc_n_read(PORT, frame + have, left)
                    : tud_cdc_n_read(PORT, skipped, left < sizeof(skipped) ? left : sizeof(skipped));
      if (have == length) on_frame();
    } else {
      have += tud_cdc_n_read(PORT, header + have, HEADER - have);
      if (have == HEADER) on_header();
    }
  }
}

static void
free_frame(void *handle, void *buffer)
{
  free(buffer);
  atomic_fetch_sub(&in_flight, 1);
}

// Some of the port's send buffer has gone to the computer.
void
tud_cdc_tx_complete_cb(uint8_t itf)
{
  if (itf == PORT && room) xSemaphoreGive(room);
}

// Waits until the send buffer has room for size bytes. The nui sends in bursts
// that are larger than the buffer, and takes 1.5s to send a dropped frame again,
// while the buffer empties in 4ms. When the computer does not read at all, only
// the first frame waits: nothing else in lwIP goes on meanwhile.
static bool
wait_for_room(size_t size)
{
  static bool stuck = false;
  while (tud_cdc_n_write_available(PORT) < size) {
    if (stuck || !up || xSemaphoreTake(room, pdMS_TO_TICKS(50)) != pdTRUE) {
      stuck = true;
      return false;
    }
  }
  stuck = false;
  return true;
}

// Called in lwIP's task alone. A frame goes out whole or not at all, so that the
// lengths stay in step.
static esp_err_t
transmit(void *handle, void *buffer, size_t size)
{
  if (!up || size > FRAME_MAX || !wait_for_room(HEADER + size)) {
    counts.send_dropped++;
    // To lwIP it is sent: a full queue is not a broken interface.
    return ESP_OK;
  }
  diag_syn(buffer, size, false);
  const uint8_t head[HEADER] = { 0, 0, size >> 8, size & 0xff };
  tud_cdc_n_write(PORT, head, HEADER);
  tud_cdc_n_write(PORT, buffer, size);
  tud_cdc_n_write_flush(PORT);
  counts.sent++;
  return ESP_OK;
}

static esp_err_t
transmit_wrap(void *handle, void *buffer, size_t size, void *pbuf)
{
  return transmit(handle, buffer, size);
}

esp_netif_t *
ether_create_netif(void)
{
  room = xSemaphoreCreateBinary();
  if (!room) return NULL;
  const esp_netif_inherent_config_t base = {
    .flags = ESP_NETIF_DHCP_CLIENT | ESP_NETIF_FLAG_EVENT_IP_MODIFIED,
    .get_ip_event = IP_EVENT_ETH_GOT_IP,
    .lost_ip_event = IP_EVENT_ETH_LOST_IP,
    .if_key = "NUNUI_ETHER",
    .if_desc = "ethernet over usb serial",
    .route_prio = 50, // above the access point's 10: the way out
  };
  const esp_netif_driver_ifconfig_t driver = {
    .handle = (void *)1, // there is only one, but NULL is not allowed
    .transmit = transmit,
    .transmit_wrap = transmit_wrap,
    .driver_free_rx_buffer = free_frame,
  };
  const struct esp_netif_netstack_config stack = {
    .lwip = { .init_fn = ethernetif_init, .input_fn = ethernetif_input },
  };
  const esp_netif_config_t config = { .base = &base, .driver = &driver, .stack = &stack };
  ether_netif = esp_netif_new(&config);
  if (!ether_netif) return NULL;
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_ETH);
  esp_netif_set_mac(ether_netif, mac);
  return ether_netif;
}

void
ether_get_counts(ether_counts_t *out)
{
  *out = counts;
}
