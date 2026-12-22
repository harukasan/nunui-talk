#include <stdio.h>
#include <string.h>
#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/array.h>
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

// _add_peer(mac, key or nil)
static mrb_value
mrb_espnow_s__add_peer(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text, key_text;
  mrb_get_args(mrb, "SS!", &mac_text, &key_text);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  uint8_t key[NUNUI_ESPNOW_KEY_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  if (!mrb_nil_p(key_text)) espnow_parse_key(mrb, key_text, key);
  return mrb_int64_value(mrb, ESPNow_add_peer(mac, mrb_nil_p(key_text) ? NULL : key));
}

// _send(mac, data)
static mrb_value
mrb_espnow_s__send(mrb_state *mrb, mrb_value self)
{
  mrb_value mac_text, data;
  mrb_get_args(mrb, "SS", &mac_text, &data);
  uint8_t mac[NUNUI_ESPNOW_MAC_LEN];
  espnow_parse_mac(mrb, mac_text, mac);
  int err = ESPNow_send(mac, (const uint8_t *)RSTRING_PTR(data), RSTRING_LEN(data));
  if (err == -3) {
    mrb_raisef(mrb, E_ARGUMENT_ERROR, "too long for ESP-NOW (%d bytes)", (int)RSTRING_LEN(data));
  }
  return mrb_int64_value(mrb, err);
}

// Returns [mac, data, secure], or nil. secure is true only for a message from
// a peer added with a key, whose tag checked.
static mrb_value
mrb_espnow_s_read(mrb_state *mrb, mrb_value self)
{
  const nunui_espnow_message_t *message = ESPNow_peek();
  if (!message) return mrb_nil_value();
  // If these raise, the message stays for the next read.
  mrb_value result = mrb_ary_new_capa(mrb, 3);
  mrb_ary_push(mrb, result, espnow_mac_text(mrb, message->mac));
  mrb_ary_push(mrb, result, mrb_str_new(mrb, (const char *)message->data, message->len));
  mrb_ary_push(mrb, result, mrb_bool_value(message->secure));
  ESPNow_pop();
  return result;
}

static mrb_value
mrb_espnow_s__delivery(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, ESPNow_delivery());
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
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_add_peer), mrb_espnow_s__add_peer, MRB_ARGS_REQ(2));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_send), mrb_espnow_s__send, MRB_ARGS_REQ(2));
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(read), mrb_espnow_s_read, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(_delivery), mrb_espnow_s__delivery, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(dropped), mrb_espnow_s_dropped, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(rejected), mrb_espnow_s_rejected, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(mac), mrb_espnow_s_mac, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_ESPNow, MRB_SYM(channel), mrb_espnow_s_channel, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_espnow_gem_final(mrb_state *mrb)
{
}
