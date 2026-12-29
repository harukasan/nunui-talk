// Host tests of espnow.c and espnow_core.c (rake test:c). The radio, the
// queue and the HMAC are stand-ins below: the tests put messages in the air and
// look at what went out, and call the callbacks as the Wi-Fi task does.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_now.h"
#include "esp_timer.h"
#include "espnow_core.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "mbedtls/md.h"
#include "nunui_espnow.h"
#include "nunui_gateway_core.h"

static int failures;
static int checks;

#define CHECK(cond)                                                                                                    \
  do {                                                                                                                 \
    checks++;                                                                                                          \
    if (!(cond)) {                                                                                                     \
      failures++;                                                                                                      \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);                                                           \
    }                                                                                                                  \
  } while (0)

// The clock.
static int64_t now_us;
int64_t esp_timer_get_time(void) { return now_us; }
static void pass_ms(int ms) { now_us += (int64_t)ms * 1000; }

// The queue between the Wi-Fi task and the Ruby task.
struct queue { void *items[64]; int count; int max; };
QueueHandle_t
xQueueCreate(int length, int size)
{
  (void)size;
  QueueHandle_t q = calloc(1, sizeof(struct queue));
  q->max = length;
  return q;
}
int
xQueueSend(QueueHandle_t q, const void *item, int wait)
{
  (void)wait;
  if (q->count >= q->max) return pdFALSE;
  memcpy(&q->items[q->count++], item, sizeof(void *));
  return pdTRUE;
}
static void wait_for_message(int ms);
int
xQueueReceive(QueueHandle_t q, void *item, int wait)
{
  if (q->count == 0) {
    wait_for_message(wait);
    if (q->count == 0) return pdFALSE;
  }
  memcpy(item, &q->items[0], sizeof(void *));
  memmove(&q->items[0], &q->items[1], sizeof(void *) * --q->count);
  return pdTRUE;
}

// Not SHA-256, only something that depends on every byte of the key and data.
const mbedtls_md_info_t *
mbedtls_md_info_from_type(mbedtls_md_type_t type)
{
  static const mbedtls_md_info_t info;
  return type == MBEDTLS_MD_SHA256 ? &info : NULL;
}
int
mbedtls_md_hmac(const mbedtls_md_info_t *info, const unsigned char *key, size_t keylen, const unsigned char *input,
                size_t ilen, unsigned char *output)
{
  (void)info;
  uint32_t h = 2166136261u;
  for (size_t i = 0; i < keylen; i++) h = (h ^ key[i]) * 16777619u;
  for (size_t i = 0; i < ilen; i++) h = (h ^ input[i]) * 16777619u;
  for (int i = 0; i < 32; i++) {
    h = (h ^ (uint32_t)i) * 16777619u;
    output[i] = (unsigned char)(h >> 24);
  }
  return 0;
}

// ESP-NOW.
static bool running;
static int inits;
static bool wifi_up = true;
static esp_now_recv_cb_t receive;
static esp_now_send_cb_t sent;
static uint8_t pmk[16];
static esp_now_peer_info_t radio_peers[ESP_NOW_MAX_TOTAL_PEER_NUM];
static int radio_count;
static uint8_t out_mac[6];
static uint8_t out[1500];
static size_t out_len;
static esp_err_t send_error;

static int
radio_find(const uint8_t *mac)
{
  for (int i = 0; i < radio_count; i++) {
    if (memcmp(radio_peers[i].peer_addr, mac, 6) == 0) return i;
  }
  return -1;
}
esp_err_t
esp_now_init(void)
{
  if (!wifi_up) return ESP_FAIL;
  running = true;
  inits++;
  radio_count = 0;
  memset(pmk, 0, sizeof(pmk));
  return ESP_OK;
}
esp_err_t
esp_now_deinit(void)
{
  running = false;
  receive = NULL;
  sent = NULL;
  radio_count = 0;
  return ESP_OK;
}
esp_err_t esp_now_get_version(uint32_t *version) { *version = 2; return ESP_OK; }
esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_t cb) { receive = cb; return ESP_OK; }
esp_err_t esp_now_register_send_cb(esp_now_send_cb_t cb) { sent = cb; return ESP_OK; }
esp_err_t esp_now_set_pmk(const uint8_t *key) { memcpy(pmk, key, 16); return ESP_OK; }
esp_err_t
esp_now_add_peer(const esp_now_peer_info_t *peer)
{
  if (radio_count >= ESP_NOW_MAX_TOTAL_PEER_NUM) return ESP_ERR_ESPNOW_FULL;
  CHECK(radio_find(peer->peer_addr) < 0);
  radio_peers[radio_count++] = *peer;
  return ESP_OK;
}
esp_err_t
esp_now_mod_peer(const esp_now_peer_info_t *peer)
{
  int i = radio_find(peer->peer_addr);
  if (i < 0) return ESP_ERR_ESPNOW_NOT_FOUND;
  radio_peers[i] = *peer;
  return ESP_OK;
}
esp_err_t
esp_now_del_peer(const uint8_t *mac)
{
  int i = radio_find(mac);
  if (i < 0) return ESP_ERR_ESPNOW_NOT_FOUND;
  radio_peers[i] = radio_peers[--radio_count];
  return ESP_OK;
}
esp_err_t
esp_now_send(const uint8_t *mac, const uint8_t *data, size_t len)
{
  CHECK(running && radio_find(mac) >= 0);
  if (send_error != ESP_OK) return send_error;
  memcpy(out_mac, mac, 6);
  memcpy(out, data, len);
  out_len = len;
  return ESP_OK;
}
esp_err_t esp_wifi_get_mac(wifi_interface_t ifx, uint8_t *mac) { (void)ifx; memset(mac, 0x11, 6); return ESP_OK; }
esp_err_t
esp_wifi_get_channel(uint8_t *primary, wifi_second_chan_t *second)
{
  *primary = 6;
  *second = WIFI_SECOND_CHAN_NONE;
  return ESP_OK;
}
static bool connected = true;
static const char *connected_ssid = "tethering";
esp_err_t
esp_wifi_sta_get_ap_info(wifi_ap_record_t *ap)
{
  ap->primary = 6;
  strcpy((char *)ap->ssid, connected_ssid);
  return wifi_up && connected ? ESP_OK : ESP_FAIL;
}
static int channel;
esp_err_t esp_wifi_start(void) { return ESP_OK; }
esp_err_t esp_wifi_disconnect(void) { return ESP_OK; }
esp_err_t
esp_wifi_set_channel(uint8_t primary, wifi_second_chan_t second)
{
  (void)second;
  if (connected) return ESP_FAIL;
  channel = primary;
  return ESP_OK;
}

static uint8_t RELAY[6] = { 2, 0, 0, 0, 0, 1 };
static uint8_t STICK[6] = { 2, 0, 0, 0, 0, 2 };
static uint8_t OTHER[6] = { 2, 0, 0, 0, 0, 3 };
static uint8_t BROADCAST[6] = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff };
static const uint8_t RELAY_KEY[17] = "relay-key-000000";
static const uint8_t STICK_KEY[17] = "stick-key-000000";

// A message in the air, with the tag of key if there is one.
static void
hear(uint8_t *from, const char *text, const uint8_t *key, int rssi)
{
  uint8_t data[1500];
  size_t len = strlen(text);
  memcpy(data, text, len);
  if (key) {
    uint8_t full[32];
    mbedtls_md_hmac(NULL, key, 16, data, len, full);
    memcpy(data + len, full, 16);
    len += 16;
  }
  wifi_pkt_rx_ctrl_t ctrl = { .rssi = rssi };
  esp_now_recv_info_t info = { .src_addr = from, .des_addr = NULL, .rx_ctrl = &ctrl };
  if (receive) receive(&info, data, (int)len);
}

static void
acknowledge(uint8_t *mac, bool ok)
{
  esp_now_send_info_t info = { .des_addr = mac };
  sent(&info, ok ? ESP_NOW_SEND_SUCCESS : ESP_NOW_SEND_FAIL);
}

// Takes the next message, and tells whether it is this text.
static bool
next_is(const uint8_t *mac, bool own, const char *text, bool secure)
{
  const nunui_espnow_message_t *m = ESPNow_peek(mac, own);
  if (!m) return false;
  bool same = m->len == (int)strlen(text) && memcmp(m->data, text, strlen(text)) == 0 && m->secure == secure;
  ESPNow_pop(m, own);
  return same;
}

static uint32_t
send_text(const uint8_t *mac, const char *text)
{
  uint32_t ticket = 0;
  return ESPNow_send(mac, (const uint8_t *)text, strlen(text), &ticket) == 0 ? ticket : 0;
}

static void
test_code_only(void)
{
  uint32_t ticket;
  CHECK(!ESPNow_active());
  CHECK(ESPNow_add_peer(STICK, NULL, false) == -1);
  CHECK(ESPNow_send(STICK, (const uint8_t *)"a", 1, &ticket) == -1);
  CHECK(ESPNow_peek(NULL, false) == NULL);
  ESPNow_close();
  wifi_up = false;
  CHECK(ESPNow_open() < 0);
  wifi_up = true;

  CHECK(ESPNow_open() == 0);
  CHECK(ESPNow_open() == 0);
  CHECK(inits == 1);
  CHECK(ESPNow_active());
  CHECK(memcmp(pmk, "pmk1234567890123", 16) == 0);

  // Anyone may be heard, but only a peer can be sent to.
  hear(OTHER, "hi", NULL, -70);
  CHECK(next_is(NULL, false, "hi", false));
  CHECK(ESPNow_send(OTHER, (const uint8_t *)"a", 1, &ticket) == -5);
  CHECK(send_text(BROADCAST, "all") != 0);
  acknowledge(BROADCAST, true);
  CHECK(ESPNow_add_peer(BROADCAST, NULL, false) == 0);
  CHECK(!ESPNow_del_peer(BROADCAST));
  CHECK(send_text(BROADCAST, "all") != 0);

  // The messages of one peer, past those of others.
  CHECK(ESPNow_add_peer(STICK, NULL, false) == 0);
  hear(OTHER, "1", NULL, -70);
  pass_ms(5);
  hear(STICK, "2", NULL, -40);
  hear(STICK, "3", NULL, -42);
  CHECK(next_is(STICK, false, "2", false));
  CHECK(next_is(NULL, false, "1", false));
  CHECK(next_is(NULL, false, "3", false));
  CHECK(ESPNow_peek(NULL, false) == NULL);
  const nunui_espnow_heard_t *heard;
  CHECK(ESPNow_heard(&heard) == 2);
  CHECK(ESPNow_heard_from(STICK)->rssi == -42);
  CHECK(ESPNow_heard_from(STICK)->at_ms - ESPNow_heard_from(OTHER)->at_ms == 5);
  CHECK(ESPNow_heard_from(RELAY) == NULL);

  // The firmware's messages, as from another nui to its relay board.
  hear(OTHER, "nunui-voice 1 a", NULL, -70);
  CHECK(ESPNow_peek(NULL, false) == NULL);

  // Also from a peer of the code.
  hear(STICK, "nunui-voice 1 a", NULL, -40);
  hear(STICK, "hello", NULL, -40);
  CHECK(next_is(STICK, false, "hello", false));
  CHECK(ESPNow_peek(NULL, false) == NULL);

  // Everything is gone at the end, and nothing is kept for the next code.
  hear(OTHER, "late", NULL, -70);
  esp_now_recv_cb_t old = receive;
  ESPNow_close();
  CHECK(!running);
  CHECK(!ESPNow_active());
  receive = old;
  hear(OTHER, "later", NULL, -70);
  receive = NULL;
  CHECK(ESPNow_open() == 0);
  CHECK(inits == 2);
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(ESPNow_heard(&heard) == 0);
  CHECK(ESPNow_send(STICK, (const uint8_t *)"a", 1, &ticket) == -5);
  ESPNow_close();
}

static void
test_keys(void)
{
  ESPNow_open();
  CHECK(ESPNow_add_peer(STICK, STICK_KEY, false) == 0);
  CHECK(ESPNow_add_peer(OTHER, RELAY_KEY, false) == 0);
  CHECK(memcmp(radio_peers[radio_find(STICK)].lmk, STICK_KEY, 16) == 0);
  CHECK(memcmp(radio_peers[radio_find(OTHER)].lmk, RELAY_KEY, 16) == 0);
  CHECK(memcmp(pmk, "pmk1234567890123", 16) == 0);
  CHECK(ESPNow_add_peer(BROADCAST, STICK_KEY, false) == -2);

  // What goes out carries the tag, up to the limit.
  uint8_t full[32];
  CHECK(send_text(STICK, "hello") != 0);
  mbedtls_md_hmac(NULL, STICK_KEY, 16, (const uint8_t *)"hello", 5, full);
  CHECK(out_len == 21 && memcmp(out, "hello", 5) == 0 && memcmp(out + 5, full, 16) == 0);
  static uint8_t big[1471];
  uint32_t ticket;
  acknowledge(STICK, true);
  CHECK(ESPNow_send(STICK, big, 1454, &ticket) == 0);
  CHECK(ESPNow_send(STICK, big, 1455, &ticket) == -3);
  CHECK(ESPNow_send(BROADCAST, big, 1470, &ticket) == 0);
  CHECK(ESPNow_send(BROADCAST, big, 1471, &ticket) == -3);

  // Only a message with the tag of that peer's key comes in.
  uint32_t rejected = ESPNow_rejected();
  hear(STICK, "plain", NULL, -40);
  hear(STICK, "a plain one longer than a tag", NULL, -40);
  hear(STICK, "wrong key", RELAY_KEY, -40);
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(ESPNow_rejected() == rejected + 3);
  CHECK(ESPNow_heard_from(STICK) == NULL);
  hear(STICK, "ok", STICK_KEY, -40);
  hear(OTHER, "ok too", RELAY_KEY, -40);
  CHECK(next_is(NULL, false, "ok", true));
  CHECK(next_is(NULL, false, "ok too", true));

  // What came before a peer goes is still checked with its key.
  hear(STICK, "last", STICK_KEY, -40);
  CHECK(ESPNow_del_peer(STICK));
  CHECK(!ESPNow_del_peer(STICK));
  CHECK(radio_find(STICK) < 0);
  CHECK(next_is(STICK, false, "last", true));

  // Six with a key, and one more only without. Adding again takes no more.
  for (uint8_t i = 0; i < 5; i++) {
    uint8_t mac[6] = { 2, 0, 0, 0, 1, i };
    CHECK(ESPNow_add_peer(mac, STICK_KEY, false) == 0);
  }
  CHECK(ESPNow_add_peer(STICK, STICK_KEY, false) == -3);
  CHECK(ESPNow_add_peer(OTHER, STICK_KEY, false) == 0);
  for (uint8_t i = 0; i < 13; i++) {
    uint8_t mac[6] = { 2, 0, 0, 0, 2, i };
    CHECK(ESPNow_add_peer(mac, NULL, false) == 0);
  }
  CHECK(ESPNow_add_peer(STICK, NULL, false) == -3);
  ESPNow_close();
}

static void
test_beside_the_relay_board(void)
{
  CHECK(ESPNow_start() == 0);
  CHECK(ESPNow_add_peer(RELAY, RELAY_KEY, true) == 0);
  int before = inits;

  // Without a code, only the firmware's messages are kept.
  hear(OTHER, "hi", NULL, -70);
  hear(RELAY, "nunui-done 1", RELAY_KEY, -50);
  CHECK(next_is(NULL, true, "nunui-done 1", true));
  CHECK(ESPNow_peek(NULL, true) == NULL);

  hear(OTHER, "before", NULL, -70);
  CHECK(ESPNow_open() == 0);
  CHECK(inits == before);
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(ESPNow_add_peer(STICK, STICK_KEY, false) == 0);
  CHECK(ESPNow_add_peer(RELAY, STICK_KEY, false) == -4);
  CHECK(!ESPNow_del_peer(RELAY));

  // Each reads its own, in any order.
  hear(STICK, "s", STICK_KEY, -40);
  hear(RELAY, "nunui-done 2", RELAY_KEY, -50);
  hear(OTHER, "nunui-done 3", NULL, -50);
  CHECK(next_is(NULL, false, "s", true));
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(ESPNow_heard_from(RELAY) == NULL);
  CHECK(next_is(NULL, true, "nunui-done 2", true));
  CHECK(next_is(NULL, true, "nunui-done 3", false));

  // Six with a key beside the relay board.
  for (uint8_t i = 0; i < 5; i++) {
    uint8_t mac[6] = { 2, 0, 0, 0, 1, i };
    CHECK(ESPNow_add_peer(mac, STICK_KEY, false) == 0);
  }
  CHECK(ESPNow_add_peer(OTHER, STICK_KEY, false) == -3);

  // The end of the code leaves the relay board, and what it sent, alone.
  hear(RELAY, "nunui-done 4", RELAY_KEY, -50);
  hear(STICK, "late", STICK_KEY, -40);
  ESPNow_close();
  CHECK(running);
  CHECK(radio_count == 2);
  CHECK(radio_find(RELAY) >= 0 && radio_find(BROADCAST) >= 0);
  CHECK(next_is(NULL, true, "nunui-done 4", true));
  CHECK(send_text(RELAY, "nunui-voice 5 a") != 0);
  CHECK(out_len == 15 + 16);
}

static void
test_full(void)
{
  // The last 32 stay when nothing is called, and the lost ones are counted.
  ESPNow_open();
  uint32_t dropped = ESPNow_dropped();
  char text[8];
  for (int i = 0; i < 40; i++) {
    snprintf(text, sizeof(text), "%d", i);
    hear(OTHER, text, NULL, -70);
  }
  CHECK(ESPNow_dropped() == dropped + 8);
  CHECK(next_is(NULL, false, "8", false));
  // The same when others are read.
  for (int i = 40; i < 60; i++) {
    snprintf(text, sizeof(text), "%d", i);
    hear(OTHER, text, NULL, -70);
    ESPNow_peek(STICK, false);
  }
  CHECK(next_is(NULL, false, "28", false));
  int left = 0;
  const nunui_espnow_message_t *m;
  while ((m = ESPNow_peek(NULL, false))) {
    ESPNow_pop(m, false);
    left++;
  }
  CHECK(left == 31);
  // Many senders: the last 20.
  for (int i = 0; i < 25; i++) {
    uint8_t mac[6] = { 2, 0, 0, 0, 3, (uint8_t)i };
    pass_ms(1);
    hear(mac, "x", NULL, -60);
    ESPNow_peek(NULL, false);
  }
  const nunui_espnow_heard_t *heard;
  CHECK(ESPNow_heard(&heard) == NUNUI_ESPNOW_MAX_HEARD);
  uint8_t old[6] = { 2, 0, 0, 0, 3, 4 };
  uint8_t kept[6] = { 2, 0, 0, 0, 3, 5 };
  CHECK(ESPNow_heard_from(old) == NULL);
  CHECK(ESPNow_heard_from(kept) != NULL);
  ESPNow_close();
}

static void
test_delivery(void)
{
  // The sends of the tests above got no result.
  pass_ms(ESPNOW_RESULT_WAIT_MS);
  ESPNow_open();
  ESPNow_add_peer(STICK, NULL, false);
  // Each send has its own result, also when they come in another order: only one
  // to an address goes out before its result.
  uint32_t voice = send_text(RELAY, "nunui-voice 6 a");
  uint32_t first = send_text(STICK, "1");
  uint32_t second = 0;
  CHECK(ESPNow_send(STICK, (const uint8_t *)"22", 2, &second) == -6);
  CHECK(out_len == 1);
  CHECK(voice && first && voice != first);
  CHECK(ESPNow_delivery(first) == 0);
  acknowledge(STICK, true);
  CHECK(ESPNow_delivery(first) == 1);
  CHECK(ESPNow_delivery(voice) == 0);
  CHECK(ESPNow_send(STICK, (const uint8_t *)"22", 2, &second) == 0);
  CHECK(out_len == 2);
  CHECK(ESPNow_delivery(second) == 0);
  acknowledge(STICK, false);
  acknowledge(RELAY, true);
  CHECK(ESPNow_delivery(second) == -1);
  CHECK(ESPNow_delivery(voice) == 1);
  CHECK(ESPNow_delivery(0) == -1);

  // A result that never comes does not pass on to the next send.
  uint32_t silent = send_text(STICK, "3");
  pass_ms(ESPNOW_RESULT_WAIT_MS);
  CHECK(ESPNow_delivery(silent) == -1);
  uint32_t next = send_text(STICK, "4");
  acknowledge(STICK, true);
  CHECK(ESPNow_delivery(silent) == -1);
  CHECK(ESPNow_delivery(next) == 1);

  // Nor does a send that did not go out take one.
  send_error = ESP_FAIL;
  CHECK(send_text(STICK, "5") == 0);
  send_error = ESP_OK;
  uint32_t after = send_text(STICK, "6");
  acknowledge(STICK, true);
  CHECK(ESPNow_delivery(after) == 1);

  // The result of a broadcast that nobody asks for is not another's.
  CHECK(ESPNow_broadcast((const uint8_t *)"hello", 5));
  CHECK(out_len == 5 && memcmp(out_mac, BROADCAST, 6) == 0);
  CHECK(send_text(BROADCAST, "7") == 0);
  acknowledge(BROADCAST, false);
  uint32_t asked = send_text(BROADCAST, "7");
  CHECK(!ESPNow_broadcast((const uint8_t *)"hello", 5));
  CHECK(out_len == 1);
  CHECK(ESPNow_delivery(asked) == 0);
  acknowledge(BROADCAST, true);
  CHECK(ESPNow_delivery(asked) == 1);
  CHECK(ESPNow_broadcast((const uint8_t *)"hello", 5));
  acknowledge(BROADCAST, true);

  // As many at once as there is room for, each to another address.
  for (uint8_t i = 0; i < ESPNOW_SENDS; i++) {
    uint8_t mac[6] = { 2, 0, 0, 0, 4, i };
    CHECK(ESPNow_add_peer(mac, NULL, false) == 0);
    CHECK(send_text(mac, "8") != 0);
  }
  CHECK(send_text(STICK, "9") == 0);
  uint8_t oldest[6] = { 2, 0, 0, 0, 4, 0 };
  acknowledge(oldest, true);
  CHECK(send_text(STICK, "9") != 0);
  send_error = ESP_FAIL;
  CHECK(!ESPNow_broadcast((const uint8_t *)"hello", 5));
  send_error = ESP_OK;
  ESPNow_close();
}

// Runs before the firmware starts ESP-NOW for good, so that close stops it.
static void
test_a_send_left_by_the_code_before(void)
{
  ESPNow_open();
  ESPNow_add_peer(STICK, NULL, false);
  uint32_t left = send_text(STICK, "1");
  ESPNow_close();
  CHECK(!running);
  CHECK(ESPNow_delivery(left) == -1);
  CHECK(!ESPNow_broadcast((const uint8_t *)"hello", 5));
  ESPNow_open();
  ESPNow_add_peer(STICK, NULL, false);
  uint32_t next = send_text(STICK, "2");
  acknowledge(STICK, true);
  CHECK(ESPNow_delivery(next) == 1);
  ESPNow_close();
}

// The gateway in the air: says hello on gateway_channel, 50ms after someone
// starts to wait there.
static int gateway_channel;
static nunui_gateway_hello_t gateway_hello;
static uint8_t gateway_key[NUNUI_GATEWAY_KEY_LEN] = { 7 };
static bool gateway_talks;
static int waits;

static void
wait_for_message(int ms)
{
  if (ms <= 0) return;
  waits++;
  if (!gateway_talks || channel != gateway_channel || ms < 50) {
    pass_ms(ms);
    return;
  }
  pass_ms(50);
  uint8_t data[NUNUI_GATEWAY_HELLO_MAX];
  size_t len = nunui_gateway_hello_write(gateway_key, &gateway_hello, data);
  wifi_pkt_rx_ctrl_t ctrl = { .rssi = -40 };
  esp_now_recv_info_t info = { .src_addr = gateway_hello.mac, .des_addr = NULL, .rx_ctrl = &ctrl };
  if (receive) receive(&info, data, (int)len);
}

static void
test_gateway(void)
{
  static const uint8_t mac[6] = { 2, 0, 0, 0, 0, 9 };
  memcpy(gateway_hello.mac, mac, 6);
  strcpy(gateway_hello.ssid, "nunui-gw-0009");
  gateway_hello.relaying = true;
  gateway_channel = 11;
  gateway_talks = true;
  char ssid[33];
  char password[NUNUI_GATEWAY_PASSWORD_LEN + 1];
  uint8_t added[6];

  // Connected already: the channel cannot change.
  CHECK(!ESPNow_find_gateway(gateway_key, ssid, password));
  connected = false;
  int64_t before = now_us;
  CHECK(ESPNow_find_gateway(gateway_key, ssid, password));
  CHECK(strcmp(ssid, "nunui-gw-0009") == 0 && strlen(password) == 32);
  CHECK(now_us - before < 700 * 1000);
  CHECK(!running);
  // Another key, one that does not relay, and none at all.
  uint8_t other_key[NUNUI_GATEWAY_KEY_LEN] = { 8 };
  before = now_us;
  CHECK(!ESPNow_find_gateway(other_key, ssid, password));
  gateway_hello.relaying = false;
  CHECK(!ESPNow_find_gateway(gateway_key, ssid, password));
  gateway_talks = false;
  CHECK(!ESPNow_find_gateway(gateway_key, ssid, password));
  CHECK(now_us - before < 3 * 3000 * 1000);
  CHECK(!running);

  // A peer of the code while the nui is on its access point.
  CHECK(!ESPNow_on_gateway());
  connected = true;
  CHECK(!ESPNow_on_gateway());
  CHECK(ESPNow_open() == 0);
  CHECK(ESPNow_add_gateway(added, false) == 0);
  CHECK(!ESPNow_gateway_takes_voice());
  connected_ssid = "nunui-gw-0009";
  CHECK(ESPNow_on_gateway());
  CHECK(!ESPNow_gateway_takes_voice());
  CHECK(ESPNow_add_gateway(added, false) == 1 && memcmp(added, mac, 6) == 0);
  CHECK(radio_peers[radio_find(mac)].encrypt);
  // Its hellos, which go on, take no room from what others say.
  uint32_t dropped = ESPNow_dropped();
  hear(OTHER, "first", NULL, -70);
  uint8_t data[NUNUI_GATEWAY_HELLO_MAX];
  size_t len = nunui_gateway_hello_write(gateway_key, &gateway_hello, data);
  esp_now_recv_info_t info = { .src_addr = gateway_hello.mac };
  for (int i = 0; i < 40; i++) receive(&info, data, (int)len);
  CHECK(next_is(NULL, false, "first", false));
  CHECK(ESPNow_dropped() == dropped);
  // While ESP-NOW is in use, there is no looking.
  connected = false;
  CHECK(!ESPNow_find_gateway(gateway_key, ssid, password));
  ESPNow_close();
  CHECK(!running);
  // For test_gateway_for_the_voice.
  gateway_hello.relaying = true;
  gateway_hello.takes_voice = true;
  gateway_talks = true;
  CHECK(ESPNow_find_gateway(gateway_key, ssid, password));
  CHECK(!ESPNow_gateway_takes_voice());
  connected = true;
  CHECK(ESPNow_gateway_takes_voice());
  connected_ssid = "tethering";
  CHECK(!ESPNow_gateway_takes_voice());
  inits = 0;
}

// The firmware sends the voice to the gateway, and a code talks with it too.
static void
test_gateway_for_the_voice(void)
{
  uint8_t mac[6] = { 2, 0, 0, 0, 0, 9 };
  uint8_t key[NUNUI_ESPNOW_KEY_LEN];
  uint8_t added[6];
  nunui_gateway_espnow_key(gateway_key, key);
  // The sends of the test above got no result.
  pass_ms(ESPNOW_RESULT_WAIT_MS);
  CHECK(ESPNow_start() == 0);
  CHECK(ESPNow_add_gateway(added, true) == 0);
  connected_ssid = "nunui-gw-0009";
  int others = radio_count;

  // It becomes the firmware's also when a code had it before.
  CHECK(ESPNow_open() == 0);
  CHECK(ESPNow_add_gateway(added, false) == 1);
  CHECK(ESPNow_add_gateway(added, true) == 1 && memcmp(added, mac, 6) == 0);
  CHECK(radio_count == others + 1 && radio_peers[radio_find(mac)].encrypt);
  CHECK(!ESPNow_del_peer(mac));
  ESPNow_close();
  CHECK(radio_find(mac) >= 0);
  hear(mac, "nunui-done 1", key, -40);
  hear(mac, "nobody reads this", key, -40);
  CHECK(next_is(NULL, true, "nunui-done 1", true));
  CHECK(ESPNow_peek(NULL, true) == NULL);

  // A code gets the rest, and cannot change or remove it.
  CHECK(ESPNow_open() == 0);
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(ESPNow_add_gateway(added, false) == 1 && memcmp(added, mac, 6) == 0);
  CHECK(radio_count == others + 1);
  CHECK(ESPNow_add_peer(mac, STICK_KEY, false) == -4);
  hear(mac, "for the code", key, -40);
  hear(mac, "nunui-done 2", key, -40);
  hear(mac, "without the key", NULL, -40);
  CHECK(next_is(mac, false, "for the code", true));
  CHECK(ESPNow_peek(NULL, false) == NULL);
  CHECK(next_is(NULL, true, "nunui-done 2", true));
  CHECK(ESPNow_peek(NULL, true) == NULL);
  CHECK(!ESPNow_del_peer(mac));
  ESPNow_close();
  CHECK(send_text(mac, "nunui-voice 3 a") != 0);
  acknowledge(mac, true);
  hear(mac, "nunui-done 3", key, -40);
  CHECK(next_is(NULL, true, "nunui-done 3", true));
  connected_ssid = "tethering";
}

int
main(void)
{
  // Before the relay board's test, after which the firmware uses ESP-NOW for good.
  test_gateway();
  test_code_only();
  test_a_send_left_by_the_code_before();
  test_keys();
  test_beside_the_relay_board();
  test_full();
  test_delivery();
  test_gateway_for_the_voice();
  printf("espnow_test: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
