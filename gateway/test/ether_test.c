// Runs components/nunui-gateway/ether.c on the host, with TinyUSB, lwIP and
// FreeRTOS stubbed out. `rake test` builds it, with ether.c's malloc and free
// as counted_malloc and counted_free.
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "gateway_internal.h"

static int checks = 0;
static int failed = 0;
#define CHECK(condition) do { \
  checks++; \
  if (!(condition)) { failed++; printf("%s:%d: %s\n", __FILE__, __LINE__, #condition); } \
} while (0)
#define CHECK_EQUAL(expected, actual) do { \
  long e = (long)(expected), a = (long)(actual); \
  checks++; \
  if (e != a) { failed++; printf("%s:%d: %s is %ld, not %ld\n", __FILE__, __LINE__, #actual, a, e); } \
} while (0)

// Memory.
static int allocated = 0;
static bool no_memory = false;
static size_t free_heap = 100 * 1024;

void *
counted_malloc(size_t size)
{
  if (no_memory) return NULL;
  allocated++;
  return malloc(size);
}

void
counted_free(void *p)
{
  if (p) allocated--;
  free(p);
}

size_t heap_caps_get_free_size(uint32_t caps) { (void)caps; return free_heap; }

// The port. What the computer has sent, and what it gets.
static uint8_t incoming[64 * 1024];
static size_t incoming_size = 0, incoming_at = 0;
static uint8_t written[256 * 1024];
static size_t written_size = 0;
static size_t write_room = SIZE_MAX;

uint32_t tud_cdc_n_available(uint8_t port) { CHECK_EQUAL(1, port); return incoming_size - incoming_at; }

uint32_t
tud_cdc_n_read(uint8_t port, void *buffer, uint32_t size)
{
  (void)port;
  size_t left = incoming_size - incoming_at;
  if (size > left) size = left;
  memcpy(buffer, incoming + incoming_at, size);
  incoming_at += size;
  return size;
}

void tud_cdc_n_read_flush(uint8_t port) { (void)port; incoming_at = incoming_size; }
uint32_t tud_cdc_n_write_available(uint8_t port) { (void)port; return write_room > UINT32_MAX ? UINT32_MAX : write_room; }

uint32_t
tud_cdc_n_write(uint8_t port, const void *buffer, uint32_t size)
{
  (void)port;
  CHECK(size <= write_room);
  memcpy(written + written_size, buffer, size);
  written_size += size;
  if (write_room != SIZE_MAX) write_room -= size;
  return size;
}

uint32_t tud_cdc_n_write_flush(uint8_t port) { (void)port; return 0; }
bool tud_cdc_n_write_clear(uint8_t port) { (void)port; return true; }

// Events: 'U' and 'D' in the order they came.
static char events[64];

esp_err_t
esp_event_post(esp_event_base_t base, int32_t id, const void *data, size_t size, uint32_t ticks)
{
  (void)data; (void)size; (void)ticks;
  CHECK(base == NUNUI_ETHER_EVENT);
  strcat(events, id == NUNUI_ETHER_UP ? "U" : "D");
  return ESP_OK;
}

// lwIP. It keeps each frame until release_frames.
static esp_netif_driver_ifconfig_t driver;
static struct { uint8_t *data; size_t size; } frames[64];
static int frame_count = 0;

esp_netif_t *
esp_netif_new(const esp_netif_config_t *config)
{
  driver = *config->driver;
  return (esp_netif_t *)&driver;
}

esp_err_t esp_netif_set_mac(esp_netif_t *netif, uint8_t *mac) { (void)netif; (void)mac; return ESP_OK; }
esp_err_t esp_read_mac(uint8_t *mac, int type) { (void)type; memset(mac, 2, 6); return ESP_OK; }
int ethernetif_init(void) { return 0; }
int ethernetif_input(void) { return 0; }

esp_err_t
esp_netif_receive(esp_netif_t *netif, void *buffer, size_t size, void *handle)
{
  CHECK(netif == (esp_netif_t *)&driver);
  CHECK(buffer == handle);
  frames[frame_count].data = buffer;
  frames[frame_count++].size = size;
  return ESP_OK;
}

static void
release_frames(void)
{
  for (int i = 0; i < frame_count; i++) driver.driver_free_rx_buffer(driver.handle, frames[i].data);
  frame_count = 0;
}

// FreeRTOS: one queue of pointers, one semaphore, and the task that writes.
static void *queue[128];
static size_t queue_length = 0;
static int queued = 0;
static TaskFunction_t writer = NULL;
static jmp_buf idle;
static void (*on_wait)(void) = NULL;

QueueHandle_t
xQueueCreate(size_t length, size_t item_size)
{
  CHECK_EQUAL(sizeof(void *), item_size);
  CHECK(length <= sizeof(queue) / sizeof(queue[0]));
  queue_length = length;
  return queue;
}

int
xQueueSend(QueueHandle_t q, const void *item, uint32_t ticks)
{
  (void)q;
  // lwIP's task must not wait for the computer.
  CHECK_EQUAL(0, ticks);
  if ((size_t)queued == queue_length) return pdFALSE;
  memcpy(&queue[queued++], item, sizeof(void *));
  return pdTRUE;
}

int
xQueueReceive(QueueHandle_t q, void *item, uint32_t ticks)
{
  (void)q; (void)ticks;
  if (queued == 0) longjmp(idle, 1);
  memcpy(item, &queue[0], sizeof(void *));
  memmove(&queue[0], &queue[1], --queued * sizeof(void *));
  return pdTRUE;
}

SemaphoreHandle_t xSemaphoreCreateBinary(void) { return &idle; }
int xSemaphoreGive(SemaphoreHandle_t semaphore) { (void)semaphore; return pdTRUE; }

int
xSemaphoreTake(SemaphoreHandle_t semaphore, uint32_t ticks)
{
  (void)semaphore; (void)ticks;
  // Nothing would ever make room.
  if (!on_wait) {
    CHECK(!"the writer waits for ever");
    exit(1);
  }
  on_wait();
  return pdTRUE;
}

int
xTaskCreatePinnedToCore(TaskFunction_t task, const char *name, uint32_t stack, void *arg, int priority, void *handle, int core)
{
  (void)name; (void)stack; (void)arg; (void)priority; (void)handle; (void)core;
  writer = task;
  return pdPASS;
}

// Runs the writing task until it has nothing more to do.
static void
run_writer(void)
{
  if (setjmp(idle) == 0) writer(NULL);
}

// What the tests do as the computer.

static void
receive(const void *data, size_t size)
{
  memcpy(incoming, data, size);
  incoming_size = size;
  incoming_at = 0;
  ether_on_receive(1, NULL);
  CHECK_EQUAL(incoming_size, incoming_at);
}

static size_t
put_frame(uint8_t *to, size_t size, uint8_t byte)
{
  const uint8_t head[4] = { size >> 24, size >> 16, size >> 8, size };
  memcpy(to, head, 4);
  memset(to + 4, byte, size);
  return 4 + size;
}

static void
receive_frame(size_t size, uint8_t byte)
{
  uint8_t data[2048];
  receive(data, put_frame(data, size, byte));
}

static void
open_port(void)
{
  ether_on_line_state(1, NULL);
  receive("\0\0\0\0", 4);
}

static bool
is_filled(const uint8_t *data, size_t size, uint8_t byte)
{
  for (size_t i = 0; i < size; i++) if (data[i] != byte) return false;
  return true;
}

static ether_counts_t before;

static void
begin(void)
{
  release_frames();
  ether_on_line_state(1, NULL);
  run_writer();
  CHECK_EQUAL(0, allocated);
  events[0] = '\0';
  written_size = 0;
  write_room = SIZE_MAX;
  on_wait = NULL;
  ether_get_counts(&before);
}

#define COUNTED(field) (ether_get_counts(&now), now.field - before.field)

static void
test_frames_in_one_piece(void)
{
  begin();
  open_port();
  CHECK(strcmp(events, "U") == 0);
  uint8_t data[4096];
  size_t size = put_frame(data, 14, 'a');
  size += put_frame(data + size, 1600, 'b');
  receive(data, size);
  CHECK_EQUAL(2, frame_count);
  CHECK_EQUAL(14, frames[0].size);
  CHECK(is_filled(frames[0].data, 14, 'a'));
  CHECK_EQUAL(1600, frames[1].size);
  CHECK(is_filled(frames[1].data, 1600, 'b'));
  release_frames();
  CHECK_EQUAL(0, allocated);
}

// Every place where a transfer can end: in the header, behind it, in the frame.
static void
test_frames_in_pieces(void)
{
  uint8_t data[256];
  memset(data, 0, 4);
  size_t size = 4;
  size += put_frame(data + size, 60, 'a');
  size += put_frame(data + size, 61, 'b');
  for (size_t piece = 1; piece <= size; piece++) {
    begin();
    for (size_t at = 0; at < size; at += piece) receive(data + at, piece < size - at ? piece : size - at);
    CHECK(strcmp(events, "U") == 0);
    CHECK_EQUAL(2, frame_count);
    CHECK(frames[0].size == 60 && is_filled(frames[0].data, 60, 'a'));
    CHECK(frames[1].size == 61 && is_filled(frames[1].data, 61, 'b'));
  }
}

static void
test_a_length_that_makes_no_sense(void)
{
  const uint32_t lengths[] = { 1, 13, 1601, 0x10000, 0xffffffff };
  for (size_t i = 0; i < sizeof(lengths) / sizeof(lengths[0]); i++) {
    ether_counts_t now;
    begin();
    open_port();
    const uint8_t head[4] = { lengths[i] >> 24, lengths[i] >> 16, lengths[i] >> 8, lengths[i] };
    receive(head, 4);
    CHECK(strcmp(events, "UD") == 0);
    CHECK_EQUAL(1, COUNTED(out_of_step));
    // Nothing is taken for a frame or a start until the port is opened again.
    receive_frame(60, 'a');
    receive("\0\0\0\0", 4);
    receive_frame(60, 'a');
    CHECK_EQUAL(0, frame_count);
    CHECK_EQUAL(0, allocated);
    CHECK(strcmp(events, "UD") == 0);
    open_port();
    receive_frame(60, 'a');
    CHECK_EQUAL(1, frame_count);
    CHECK(strcmp(events, "UDU") == 0);
  }
}

static void
test_a_frame_before_the_start(void)
{
  ether_counts_t now;
  begin();
  ether_on_line_state(1, NULL);
  receive_frame(60, 'a');
  CHECK_EQUAL(0, frame_count);
  CHECK_EQUAL(1, COUNTED(out_of_step));
  CHECK(strcmp(events, "") == 0);
}

// The port closes, or opens again, anywhere in a header or a frame.
static void
test_the_port_closes_on_the_way(void)
{
  uint8_t data[64];
  size_t size = put_frame(data, 60, 'a');
  for (size_t part = 1; part < size; part++) {
    begin();
    open_port();
    receive(data, part);
    CHECK_EQUAL(part >= 4 ? 1 : 0, allocated);
    ether_on_line_state(1, NULL);
    CHECK(strcmp(events, "UD") == 0);
    CHECK_EQUAL(0, allocated);
    receive("\0\0\0\0", 4);
    receive_frame(61, 'b');
    CHECK_EQUAL(1, frame_count);
    CHECK(frames[0].size == 61 && is_filled(frames[0].data, 61, 'b'));
  }
  // None of the frames that were cut off still counts as in flight.
  begin();
  open_port();
  for (int i = 0; i < 16; i++) receive_frame(60, 'a');
  CHECK_EQUAL(16, frame_count);
}

static void
test_more_frames_than_lwip_takes(void)
{
  ether_counts_t now;
  begin();
  open_port();
  for (int i = 0; i < 18; i++) receive_frame(60, i);
  CHECK_EQUAL(16, frame_count);
  CHECK_EQUAL(16, COUNTED(received));
  CHECK_EQUAL(2, COUNTED(receive_dropped));
  release_frames();
  CHECK_EQUAL(0, allocated);
  // The dropped ones have been read past.
  receive_frame(61, 'b');
  CHECK_EQUAL(1, frame_count);
  CHECK(frames[0].size == 61 && is_filled(frames[0].data, 61, 'b'));
}

static void
test_no_memory_for_a_frame(void)
{
  ether_counts_t now;
  begin();
  open_port();
  no_memory = true;
  receive_frame(1600, 'a');
  no_memory = false;
  receive_frame(60, 'b');
  CHECK_EQUAL(1, frame_count);
  CHECK(is_filled(frames[0].data, 60, 'b'));
  CHECK_EQUAL(1, COUNTED(receive_dropped));
}

static void
send_frame(size_t size, uint8_t byte)
{
  uint8_t data[2048];
  memset(data, byte, size);
  CHECK_EQUAL(ESP_OK, driver.transmit(driver.handle, data, size));
}

static void
test_frames_to_the_computer(void)
{
  begin();
  open_port();
  send_frame(60, 'a');
  send_frame(1514, 'b');
  run_writer();
  CHECK_EQUAL(4 + 60 + 4 + 1514, written_size);
  CHECK(memcmp(written, "\0\0\0\x3c", 4) == 0 && is_filled(written + 4, 60, 'a'));
  CHECK(memcmp(written + 64, "\0\0\x05\xea", 4) == 0 && is_filled(written + 68, 1514, 'b'));
  CHECK_EQUAL(0, allocated);
}

static void make_room(void) { write_room += 32; }

static void
test_a_frame_waits_for_room(void)
{
  begin();
  open_port();
  write_room = 0;
  on_wait = make_room;
  send_frame(60, 'a');
  run_writer();
  // CHECK in tud_cdc_n_write sees that it did not start before all of it fits.
  CHECK_EQUAL(64, written_size);
}

static void close_port(void) { ether_on_line_state(1, NULL); }

static void
test_the_port_closes_while_a_frame_waits(void)
{
  begin();
  open_port();
  write_room = 0;
  on_wait = close_port;
  send_frame(60, 'a');
  send_frame(60, 'b');
  run_writer();
  CHECK_EQUAL(0, written_size);
  CHECK_EQUAL(0, allocated);
}

static void
test_frames_to_the_computer_that_are_dropped(void)
{
  ether_counts_t now;
  begin();
  // The port is closed.
  send_frame(60, 'a');
  CHECK_EQUAL(1, COUNTED(send_dropped));
  open_port();
  // Too little RAM would be left.
  free_heap = 24 * 1024;
  send_frame(60, 'a');
  free_heap = 100 * 1024;
  CHECK_EQUAL(2, COUNTED(send_dropped));
  no_memory = true;
  send_frame(60, 'a');
  no_memory = false;
  CHECK_EQUAL(3, COUNTED(send_dropped));
  // The computer does not read.
  for (int i = 0; i < 50; i++) send_frame(60, 'a');
  CHECK_EQUAL(5, COUNTED(send_dropped));
  CHECK_EQUAL(48, allocated);
  run_writer();
  CHECK_EQUAL(48, COUNTED(sent));
  CHECK_EQUAL(48 * 64, written_size);
  CHECK_EQUAL(0, allocated);
}

int
main(void)
{
  CHECK(ether_create_netif() != NULL);
  test_frames_in_one_piece();
  test_frames_in_pieces();
  test_a_length_that_makes_no_sense();
  test_a_frame_before_the_start();
  test_the_port_closes_on_the_way();
  test_more_frames_than_lwip_takes();
  test_no_memory_for_a_frame();
  test_frames_to_the_computer();
  test_a_frame_waits_for_room();
  test_the_port_closes_while_a_frame_waits();
  test_frames_to_the_computer_that_are_dropped();
  begin();
  printf("ether_test: %d checks, %d failed\n", checks, failed);
  return failed ? 1 : 0;
}
