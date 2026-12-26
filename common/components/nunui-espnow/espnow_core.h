// The parts of espnow.c that need neither the radio nor FreeRTOS, so that they
// are tested on the host (rake test:c): the messages that wait to be read, who
// was heard lately, and what became of each send. Nothing here locks.
#ifndef NUNUI_ESPNOW_CORE_H_
#define NUNUI_ESPNOW_CORE_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "nunui_espnow.h"

// Messages, oldest first. When max wait already, the oldest gives way.
typedef struct {
  nunui_espnow_message_t *first;
  nunui_espnow_message_t *last;
  int count;
  int max;
} espnow_inbox_t;

// Takes over the message (from malloc). Returns how many were dropped, 0 or 1.
int espnow_inbox_push(espnow_inbox_t *inbox, nunui_espnow_message_t *message);
// The oldest message, or with mac, the oldest from it. NULL if there is none.
nunui_espnow_message_t *espnow_inbox_find(const espnow_inbox_t *inbox, const uint8_t *mac);
// Takes the message out and frees it. Does nothing if it is not in the inbox.
void espnow_inbox_remove(espnow_inbox_t *inbox, const nunui_espnow_message_t *message);
void espnow_inbox_clear(espnow_inbox_t *inbox);

// The senders heard last. When it is full, the one not heard for the longest
// gives way.
typedef struct {
  nunui_espnow_heard_t entries[NUNUI_ESPNOW_MAX_HEARD];
  int count;
} espnow_heard_table_t;

void espnow_heard_note(espnow_heard_table_t *table, const uint8_t *mac, int8_t rssi, uint32_t at_ms);
const nunui_espnow_heard_t *espnow_heard_find(const espnow_heard_table_t *table, const uint8_t *mac);

// The last sends. Each has a ticket, 1 or more. A result only names the
// receiver, and the results of sends close together may come in another order
// (ESP-IDF's guide on ESP-NOW), so only one send to a receiver waits at a time.
#define ESPNOW_SENDS 16
// A send whose result has not come by then gets none, so that it does not
// take the result of a later one.
#define ESPNOW_RESULT_WAIT_MS 1000

typedef struct {
  uint32_t ticket;
  uint32_t at_ms;
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  int8_t result; // as espnow_sends_delivery
} espnow_send_t;

typedef struct {
  espnow_send_t entries[ESPNOW_SENDS];
  uint32_t last_ticket;
} espnow_sends_t;

// Call it before the message goes out, as the result may come before the call
// that sends it returns. Returns the ticket, or 0 if this has to wait for the
// result of an earlier one.
uint32_t espnow_sends_begin(espnow_sends_t *sends, const uint8_t *mac, uint32_t now_ms);
// The message did not go out after all.
void espnow_sends_cancel(espnow_sends_t *sends, uint32_t ticket);
void espnow_sends_result(espnow_sends_t *sends, const uint8_t *mac, bool delivered, uint32_t now_ms);
// No more results will come, as the radio stops: those without one are lost.
void espnow_sends_forget(espnow_sends_t *sends);
// 1 delivered, -1 lost, 0 while the result may still come.
int espnow_sends_delivery(const espnow_sends_t *sends, uint32_t ticket, uint32_t now_ms);

#endif /* NUNUI_ESPNOW_CORE_H_ */
