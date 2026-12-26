#include <stdlib.h>
#include <string.h>

#include "espnow_core.h"

static bool
same_mac(const uint8_t *a, const uint8_t *b)
{
  return memcmp(a, b, NUNUI_ESPNOW_MAC_LEN) == 0;
}

int
espnow_inbox_push(espnow_inbox_t *inbox, nunui_espnow_message_t *message)
{
  int dropped = 0;
  if (inbox->count >= inbox->max) {
    espnow_inbox_remove(inbox, inbox->first);
    dropped = 1;
  }
  message->next = NULL;
  if (inbox->last) {
    inbox->last->next = message;
  } else {
    inbox->first = message;
  }
  inbox->last = message;
  inbox->count++;
  return dropped;
}

nunui_espnow_message_t *
espnow_inbox_find(const espnow_inbox_t *inbox, const uint8_t *mac)
{
  nunui_espnow_message_t *message = inbox->first;
  while (message && mac && !same_mac(message->mac, mac)) message = message->next;
  return message;
}

void
espnow_inbox_remove(espnow_inbox_t *inbox, const nunui_espnow_message_t *message)
{
  nunui_espnow_message_t *before = NULL;
  nunui_espnow_message_t *m = inbox->first;
  while (m && m != message) {
    before = m;
    m = m->next;
  }
  if (!m) return;
  if (before) {
    before->next = m->next;
  } else {
    inbox->first = m->next;
  }
  if (inbox->last == m) inbox->last = before;
  inbox->count--;
  free(m);
}

void
espnow_inbox_clear(espnow_inbox_t *inbox)
{
  while (inbox->first) espnow_inbox_remove(inbox, inbox->first);
}

static int
heard_index(const espnow_heard_table_t *table, const uint8_t *mac)
{
  for (int i = 0; i < table->count; i++) {
    if (same_mac(table->entries[i].mac, mac)) return i;
  }
  return -1;
}

void
espnow_heard_note(espnow_heard_table_t *table, const uint8_t *mac, int8_t rssi, uint32_t at_ms)
{
  int index = heard_index(table, mac);
  if (index < 0 && table->count < NUNUI_ESPNOW_MAX_HEARD) index = table->count++;
  if (index < 0) {
    index = 0;
    for (int i = 1; i < table->count; i++) {
      // Compares the difference, as the clock goes round after 49 days.
      if ((int32_t)(table->entries[i].at_ms - table->entries[index].at_ms) < 0) index = i;
    }
  }
  nunui_espnow_heard_t *entry = &table->entries[index];
  memcpy(entry->mac, mac, NUNUI_ESPNOW_MAC_LEN);
  entry->rssi = rssi;
  entry->at_ms = at_ms;
}

const nunui_espnow_heard_t *
espnow_heard_find(const espnow_heard_table_t *table, const uint8_t *mac)
{
  int index = heard_index(table, mac);
  return index < 0 ? NULL : &table->entries[index];
}

static bool
waiting(const espnow_send_t *entry, uint32_t now_ms)
{
  return entry->ticket != 0 && entry->result == 0 && now_ms - entry->at_ms < ESPNOW_RESULT_WAIT_MS;
}

static espnow_send_t *
waiting_for(espnow_sends_t *sends, const uint8_t *mac, uint32_t now_ms)
{
  for (int i = 0; i < ESPNOW_SENDS; i++) {
    espnow_send_t *entry = &sends->entries[i];
    if (waiting(entry, now_ms) && same_mac(entry->mac, mac)) return entry;
  }
  return NULL;
}

uint32_t
espnow_sends_begin(espnow_sends_t *sends, const uint8_t *mac, uint32_t now_ms)
{
  if (waiting_for(sends, mac, now_ms)) return 0;
  uint32_t ticket = sends->last_ticket + 1;
  if (ticket == 0) ticket = 1;
  espnow_send_t *entry = &sends->entries[ticket % ESPNOW_SENDS];
  // Its result would find no send.
  if (waiting(entry, now_ms)) return 0;
  sends->last_ticket = ticket;
  entry->ticket = sends->last_ticket;
  entry->at_ms = now_ms;
  memcpy(entry->mac, mac, NUNUI_ESPNOW_MAC_LEN);
  entry->result = 0;
  return entry->ticket;
}

void
espnow_sends_cancel(espnow_sends_t *sends, uint32_t ticket)
{
  espnow_send_t *entry = &sends->entries[ticket % ESPNOW_SENDS];
  if (entry->ticket == ticket) entry->result = -1;
}

void
espnow_sends_result(espnow_sends_t *sends, const uint8_t *mac, bool delivered, uint32_t now_ms)
{
  espnow_send_t *entry = waiting_for(sends, mac, now_ms);
  if (entry) entry->result = delivered ? 1 : -1;
}

void
espnow_sends_forget(espnow_sends_t *sends)
{
  for (int i = 0; i < ESPNOW_SENDS; i++) {
    if (sends->entries[i].result == 0) sends->entries[i].result = -1;
  }
}

int
espnow_sends_delivery(const espnow_sends_t *sends, uint32_t ticket, uint32_t now_ms)
{
  const espnow_send_t *entry = &sends->entries[ticket % ESPNOW_SENDS];
  // 0, or so long ago that it is forgotten.
  if (ticket == 0 || entry->ticket != ticket) return -1;
  if (entry->result != 0) return entry->result;
  return waiting(entry, now_ms) ? 0 : -1;
}
