#include <stdio.h>
#include <string.h>
#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/array.h>
#include <mruby/hash.h>
#include <mruby/presym.h>
#include <mruby/string.h>

// Reads "aa:bb:cc:dd:ee:ff" (or with "-", or none) into 6 bytes.
static void
espnow_parse_mac(mrb_state *mrb, mrb_value text, uint8_t *mac)
{
  const char *s = mrb_string_cstr(mrb, text);
  unsigned int b[NUNUI_ESPNOW_MAC_LEN];
  int n = -1;
  if (sscanf(s, "%2x:%2x:%2x:%2x:%2x:%2x%n", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &n) != 6 &&
      sscanf(s, "%2x-%2x-%2x-%2x-%2x-%2x%n", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &n) != 6 &&
      sscanf(s, "%2x%2x%2x%2x%2x%2x%n", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &n) != 6) {
    n = -1;
  }
  if (n < 0 || s[n] != '\0') {
    mrb_raisef(mrb, E_ARGUMENT_ERROR, "%s is not a MAC address such as aa:bb:cc:dd:ee:ff", s);
  }
  for (int i = 0; i < NUNUI_ESPNOW_MAC_LEN; i++) mac[i] = (uint8_t)b[i];
}

// Reads 32 hex digits into 16 bytes.
static void
espnow_parse_key(mrb_state *mrb, mrb_value text, uint8_t *key)
{
  const char *s = mrb_string_cstr(mrb, text);
  if (strlen(s) != NUNUI_ESPNOW_KEY_LEN * 2) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "a key is 32 hex digits");
  }
  for (int i = 0; i < NUNUI_ESPNOW_KEY_LEN; i++) {
    unsigned int b;
    int n = -1;
    char pair[3] = { s[i * 2], s[i * 2 + 1], '\0' };
    if (sscanf(pair, "%2x%n", &b, &n) != 1 || n != 2) {
      mrb_raise(mrb, E_ARGUMENT_ERROR, "a key is 32 hex digits");
    }
    key[i] = (uint8_t)b;
  }
}

static mrb_value
espnow_mac_text(mrb_state *mrb, const uint8_t *mac)
{
  char text[18];
  snprintf(text, sizeof(text), "%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return mrb_str_new_cstr(mrb, text);
}

static mrb_value
mrb_espnow_s__start(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, ESPNow_start());
}

static mrb_value
mrb_espnow_s__open(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, ESPNow_open());
}

static mrb_value
mrb_espnow_s_close(mrb_state *mrb, mrb_value self)
{
  ESPNow_close();
  return mrb_nil_value();
}

static mrb_value
mrb_espnow_s__active(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(ESPNow_active());
}

// find_gateway(key) -> [ssid, password] of the access point of a gateway that
// has the same key (64 hex digits) and relays now, or nil. Only before Wi-Fi
// connects, and takes up to 3 seconds.
static mrb_value
mrb_espnow_s_find_gateway(mrb_state *mrb, mrb_value self)
{
  const char *hex;
  mrb_int length;
  uint8_t key[NUNUI_GATEWAY_KEY_LEN];
  char ssid[33];
  char password[NUNUI_GATEWAY_PASSWORD_LEN + 1];
  mrb_get_args(mrb, "s", &hex, &length);
  if (!nunui_gateway_key_parse(hex, length, key)) mrb_raise(mrb, E_ARGUMENT_ERROR, "a gateway_key is 64 hex digits");
  if (!ESPNow_find_gateway(key, ssid, password)) return mrb_nil_value();
  mrb_value pair[2] = { mrb_str_new_cstr(mrb, ssid), mrb_str_new_cstr(mrb, password) };
  return mrb_ary_new_from_values(mrb, 2, pair);
}

static mrb_value
mrb_espnow_s_on_gateway_p(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(ESPNow_on_gateway());
}

static mrb_value
mrb_espnow_s_gateway_takes_voice_p(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(ESPNow_gateway_takes_voice());
}

// _add_gateway(own) -> its MAC address, nil when not connected to it, or an error
// number as _add_peer.
static mrb_value
mrb_espnow_s__add_gateway(mrb_state *mrb, mrb_value self)
{
  mrb_bool own;
  mrb_get_args(mrb, "b", &own);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  int result = ESPNow_add_gateway(mac, own);
  if (result == 0) return mrb_nil_value();
  if (result < 0) return mrb_fixnum_value(result);
  return espnow_mac_text(mrb, mac);
}

// _add_peer(mac, key or nil, own)
static mrb_value
mrb_espnow_s__add_peer(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text, key_text;
  mrb_bool own;
  mrb_get_args(mrb, "SS!b", &mac_text, &key_text, &own);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  uint8_t key[NUNUI_ESPNOW_KEY_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  if (!mrb_nil_p(key_text)) espnow_parse_key(mrb, key_text, key);
  return mrb_int64_value(mrb, ESPNow_add_peer(mac, mrb_nil_p(key_text) ? NULL : key, own));
}

static mrb_value
mrb_espnow_s_del_peer(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text;
  mrb_get_args(mrb, "S", &mac_text);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  return mrb_bool_value(ESPNow_del_peer(mac));
}

// _post(mac, data). Returns the ticket, or a negative value on error.
static mrb_value
mrb_espnow_s__post(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text, data;
  mrb_get_args(mrb, "SS", &mac_text, &data);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  uint32_t ticket = 0;
  int err = ESPNow_send(mac, (const uint8_t *)RSTRING_PTR(data), RSTRING_LEN(data), &ticket);
  if (err == -3) {
    mrb_raisef(mrb, E_ARGUMENT_ERROR, "ESP-NOW sends up to %d bytes, or %d to a peer with a key: %d bytes",
               NUNUI_ESPNOW_MAX_DATA, NUNUI_ESPNOW_MAX_DATA - NUNUI_ESPNOW_TAG_LEN, (int)RSTRING_LEN(data));
  }
  return err == 0 ? mrb_uint64_value(mrb, ticket) : mrb_int64_value(mrb, err);
}

// _delivery(ticket)
static mrb_value
mrb_espnow_s__delivery(mrb_state *mrb, mrb_value self)
{
  mrb_int ticket;
  mrb_get_args(mrb, "i", &ticket);
  return mrb_int64_value(mrb, ESPNow_delivery((uint32_t)ticket));
}

// Returns [mac, data, secure, rssi], or nil. secure is true only for a message
// from a peer added with a key, whose tag checked.
static mrb_value
espnow_take(mrb_state *mrb, const uint8_t *mac, bool own)
{
  const nunui_espnow_message_t *message = ESPNow_peek(mac, own);
  if (!message) return mrb_nil_value();
  // If these raise, the message stays for the next time.
  mrb_value result = mrb_ary_new_capa(mrb, 4);
  mrb_ary_push(mrb, result, espnow_mac_text(mrb, message->mac));
  mrb_ary_push(mrb, result, mrb_str_new(mrb, (const char *)message->data, message->len));
  mrb_ary_push(mrb, result, mrb_bool_value(message->secure));
  mrb_ary_push(mrb, result, mrb_fixnum_value(message->rssi));
  ESPNow_pop(message, own);
  return result;
}

// _take(mac or nil)
static mrb_value
mrb_espnow_s__take(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text;
  mrb_get_args(mrb, "S!", &mac_text);
  if (mrb_nil_p(mac_text)) return espnow_take(mrb, NULL, false);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  return espnow_take(mrb, mac, false);
}

static mrb_value
mrb_espnow_s_recv_own(mrb_state *mrb, mrb_value self)
{
  return espnow_take(mrb, NULL, true);
}

static mrb_value
mrb_espnow_s__any(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(ESPNow_peek(NULL, false) != NULL);
}

// Returns { mac => [rssi, ms] }.
static mrb_value
mrb_espnow_s__peers_table(mrb_state *mrb, mrb_value self)
{
  const nunui_espnow_heard_t *entries;
  int count = ESPNow_heard(&entries);
  mrb_value table = mrb_hash_new_capa(mrb, count);
  int ai = mrb_gc_arena_save(mrb);
  for (int i = 0; i < count; i++) {
    mrb_value entry = mrb_ary_new_capa(mrb, 2);
    mrb_ary_push(mrb, entry, mrb_fixnum_value(entries[i].rssi));
    mrb_ary_push(mrb, entry, mrb_uint64_value(mrb, entries[i].at_ms));
    mrb_hash_set(mrb, table, espnow_mac_text(mrb, entries[i].mac), entry);
    mrb_gc_arena_restore(mrb, ai);
  }
  return table;
}

// _rssi(mac). nil if nothing came from it.
static mrb_value
mrb_espnow_s__rssi(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text;
  mrb_get_args(mrb, "S", &mac_text);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  const nunui_espnow_heard_t *entry = ESPNow_heard_from(mac);
  return entry ? mrb_fixnum_value(entry->rssi) : mrb_nil_value();
}

static mrb_value
mrb_espnow_s_dropped(mrb_state *mrb, mrb_value self)
{
  return mrb_uint64_value(mrb, ESPNow_dropped());
}

static mrb_value
mrb_espnow_s_rejected(mrb_state *mrb, mrb_value self)
{
  return mrb_uint64_value(mrb, ESPNow_rejected());
}

static mrb_value
mrb_espnow_s_mac(mrb_state *mrb, mrb_value self)
{
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  if (ESPNow_own_mac(mac) != 0) return mrb_nil_value();
  return espnow_mac_text(mrb, mac);
}

static mrb_value
mrb_espnow_s_channel(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, ESPNow_channel());
}

void
mrb_picoruby_nunui_espnow_gem_init(mrb_state *mrb)
{
  struct RClass *module_ESPNow = mrb_define_module_id(mrb, MRB_SYM(ESPNow));

  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_start), mrb_espnow_s__start, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_open), mrb_espnow_s__open, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(close), mrb_espnow_s_close, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_active), mrb_espnow_s__active, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_add_peer), mrb_espnow_s__add_peer, MRB_ARGS_REQ(3));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(find_gateway), mrb_espnow_s_find_gateway, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM_Q(on_gateway), mrb_espnow_s_on_gateway_p, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_add_gateway), mrb_espnow_s__add_gateway, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM_Q(gateway_takes_voice), mrb_espnow_s_gateway_takes_voice_p, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(del_peer), mrb_espnow_s_del_peer, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_post), mrb_espnow_s__post, MRB_ARGS_REQ(2));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_delivery), mrb_espnow_s__delivery, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_take), mrb_espnow_s__take, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(recv_own), mrb_espnow_s_recv_own, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_any), mrb_espnow_s__any, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_peers_table), mrb_espnow_s__peers_table, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_rssi), mrb_espnow_s__rssi, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(dropped), mrb_espnow_s_dropped, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(rejected), mrb_espnow_s_rejected, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(mac), mrb_espnow_s_mac, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(channel), mrb_espnow_s_channel, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_espnow_gem_final(mrb_state *mrb)
{
}
