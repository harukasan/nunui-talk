// A network interface on the second USB serial port. "4 bytes of length, big
// endian, then the Ethernet frame" both ways, as gateway/README.md describes.
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_netif_net_stack.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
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
// Frames that wait for the computer to read, and the RAM they leave to Wi-Fi.
#define OUTGOING_MAX 48
#define SPARE_MIN (24 * 1024)

static const char *TAG = "nunui_ether";

static esp_netif_t *ether_netif = NULL;
// Written in TinyUSB's task, and read in lwIP's too.
static volatile bool up = false;
static atomic_int in_flight = 0;
static ether_counts_t counts;
static SemaphoreHandle_t room = NULL;

typedef struct {
  uint16_t size;
  uint8_t data[];
} out_frame_t;

static QueueHandle_t outgoing = NULL;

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

// Writes the frames to the computer. When it is busy and reads late, they wait
// here, so that lwIP goes on and Wi-Fi's few buffers become free: the nui sends
// 32KB at once, and takes 1.5s to send a dropped frame again.
static void
write_frames(void *arg)
{
  out_frame_t *out;
  while (true) {
    xQueueReceive(outgoing, &out, portMAX_DELAY);
    // Whole or not at all, so that the lengths stay in step.
    while (up && tud_cdc_n_write_available(PORT) < HEADER + out->size) xSemaphoreTake(room, pdMS_TO_TICKS(100));
    if (up) {
      const uint8_t head[HEADER] = { 0, 0, out->size >> 8, out->size & 0xff };
      tud_cdc_n_write(PORT, head, HEADER);
      tud_cdc_n_write(PORT, out->data, out->size);
      tud_cdc_n_write_flush(PORT);
      counts.sent++;
    }
    free(out);
  }
}

// Called in lwIP's task alone.
static esp_err_t
transmit(void *handle, void *buffer, size_t size)
{
  out_frame_t *out = NULL;
  if (up && size <= FRAME_MAX && heap_caps_get_free_size(MALLOC_CAP_INTERNAL) >= SPARE_MIN + size) {
    out = malloc(sizeof(out_frame_t) + size);
  }
  if (out) {
    out->size = size;
    memcpy(out->data, buffer, size);
    if (xQueueSend(outgoing, &out, 0) == pdTRUE) return ESP_OK;
    free(out);
  }
  counts.send_dropped++;
  // To lwIP it is sent: a full queue is not a broken interface.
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
  outgoing = xQueueCreate(OUTGOING_MAX, sizeof(out_frame_t *));
  if (!room || !outgoing) return NULL;
  // More urgent than TinyUSB's task, which then finds the whole frame to send.
  if (xTaskCreatePinnedToCore(write_frames, "ether_out", 2560, NULL, 6, NULL, 1) != pdPASS) return NULL;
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
