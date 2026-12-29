#include <stdio.h>

#include <mruby.h>
#include <mruby/array.h>
#include <mruby/hash.h>
#include <mruby/presym.h>
#include <mruby/string.h>

static void
set(mrb_state *mrb, mrb_value hash, const char *key, mrb_value value)
{
  mrb_hash_set(mrb, hash, mrb_str_new_cstr(mrb, key), value);
}

static mrb_value
mac_string(mrb_state *mrb, const uint8_t *mac)
{
  char s[18];
  snprintf(s, sizeof(s), "%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return mrb_str_new_cstr(mrb, s);
}

// Gateway.status -> Hash with String keys, ready for JSON.
static mrb_value
mrb_gateway_s_status(mrb_state *mrb, mrb_value self)
{
  gateway_status_t status;
  Gateway_get_status(&status);
  gateway_relay_t relay;
  Gateway_get_relay(&relay);
  mrb_value hash = mrb_hash_new(mrb);
  set(mrb, hash, "version", mrb_str_new_cstr(mrb, status.version));
  set(mrb, hash, "mac", mac_string(mrb, status.mac));
  set(mrb, hash, "reset_reason", mrb_str_new_cstr(mrb, status.reset_reason));
  set(mrb, hash, "free_heap", mrb_int_value(mrb, status.free_heap));
  set(mrb, hash, "min_free_heap", mrb_int_value(mrb, status.min_free_heap));
  set(mrb, hash, "largest_block", mrb_int_value(mrb, status.largest_block));
  set(mrb, hash, "ssid", mrb_str_new_cstr(mrb, relay.ssid));
  set(mrb, hash, "channel", mrb_fixnum_value(relay.channel));
  set(mrb, hash, "relay", mrb_str_new_cstr(mrb, relay.failed ? "failed" : relay.ready ? "ready" : "down"));
  mrb_value stations = mrb_ary_new_capa(mrb, relay.station_count);
  for (int i = 0; i < relay.station_count; i++) {
    mrb_ary_push(mrb, stations, mac_string(mrb, relay.stations[i]));
  }
  set(mrb, hash, "stations", stations);
  set(mrb, hash, "frames_received", mrb_int_value(mrb, relay.frames_received));
  set(mrb, hash, "frames_sent", mrb_int_value(mrb, relay.frames_sent));
  set(mrb, hash, "frames_dropped", mrb_int_value(mrb, relay.frames_dropped));
  set(mrb, hash, "out_of_step", mrb_int_value(mrb, relay.out_of_step));
  return hash;
}

// Gateway.password -> String, or nil before Gateway.start.
static mrb_value
mrb_gateway_s_password(mrb_state *mrb, mrb_value self)
{
  gateway_relay_t relay;
  Gateway_get_relay(&relay);
  return relay.password[0] ? mrb_str_new_cstr(mrb, relay.password) : mrb_nil_value();
}

// Gateway.espnow_key -> the key of ESPNow.add_peer for a nui with the same
// gateway_key, or nil before Gateway.start.
static mrb_value
mrb_gateway_s_espnow_key(mrb_state *mrb, mrb_value self)
{
  gateway_relay_t relay;
  Gateway_get_relay(&relay);
  if (!relay.password[0]) return mrb_nil_value();
  char hex[33];
  for (int i = 0; i < 16; i++) snprintf(hex + i * 2, 3, "%02x", relay.espnow_key[i]);
  return mrb_str_new_cstr(mrb, hex);
}

// Gateway.start_radio(channel) -> true, or false when Wi-Fi does not start.
static mrb_value
mrb_gateway_s_start_radio(mrb_state *mrb, mrb_value self)
{
  mrb_int channel;
  mrb_get_args(mrb, "i", &channel);
  int result = Gateway_start_radio(channel);
  if (result == -1) mrb_raise(mrb, E_ARGUMENT_ERROR, "the channel must be 1 to 11");
  return mrb_bool_value(result == 0);
}

// Gateway.scan -> [[channel, rssi], ...], or nil when it cannot.
static mrb_value
mrb_gateway_s_scan(mrb_state *mrb, mrb_value self)
{
  gateway_access_point_t found[40];
  int count = Gateway_scan(found, 40);
  if (count < 0) return mrb_nil_value();
  mrb_value list = mrb_ary_new_capa(mrb, count);
  for (int i = 0; i < count; i++) {
    mrb_value pair[2] = { mrb_fixnum_value(found[i].channel), mrb_fixnum_value(found[i].rssi) };
    mrb_ary_push(mrb, list, mrb_ary_new_from_values(mrb, 2, pair));
  }
  return list;
}

// Gateway.start(key, channel) -> true, or false when Wi-Fi does not start.
static mrb_value
mrb_gateway_s_start(mrb_state *mrb, mrb_value self)
{
  const char *key;
  mrb_int length, channel;
  mrb_get_args(mrb, "si", &key, &length, &channel);
  int result = Gateway_start(key, length, channel);
  if (result == -1) mrb_raise(mrb, E_ARGUMENT_ERROR, "the key must be 64 hexadecimal digits, and the channel 1 to 11");
  return mrb_bool_value(result == 0);
}

// Gateway.take_voice(on): whether the hellos say that the computer speaks for the nuis.
static mrb_value
mrb_gateway_s_take_voice(mrb_state *mrb, mrb_value self)
{
  mrb_bool on;
  mrb_get_args(mrb, "b", &on);
  Gateway_take_voice(on);
  return mrb_nil_value();
}

// Gateway.next_event -> ["relay", true or false], ["station", true or false, mac] or nil.
static mrb_value
mrb_gateway_s_next_event(mrb_state *mrb, mrb_value self)
{
  gateway_event_t event;
  if (!Gateway_next_event(&event)) return mrb_nil_value();
  bool station = event.type == GATEWAY_EVENT_STATION_JOINED || event.type == GATEWAY_EVENT_STATION_LEFT;
  bool on = event.type == GATEWAY_EVENT_STATION_JOINED || event.type == GATEWAY_EVENT_RELAY_UP;
  mrb_value list = mrb_ary_new_capa(mrb, 3);
  mrb_ary_push(mrb, list, mrb_str_new_cstr(mrb, station ? "station" : "relay"));
  mrb_ary_push(mrb, list, mrb_bool_value(on));
  if (station) mrb_ary_push(mrb, list, mac_string(mrb, event.mac));
  return list;
}

// Gateway.write_line(line): puts, but the logs of other tasks do not get into it.
static mrb_value
mrb_gateway_s_write_line(mrb_state *mrb, mrb_value self)
{
  mrb_value line;
  mrb_get_args(mrb, "S", &line);
  line = mrb_str_cat_lit(mrb, mrb_str_dup(mrb, line), "\n");
  Gateway_write_line(RSTRING_PTR(line), RSTRING_LEN(line));
  return mrb_nil_value();
}

static mrb_value
mrb_gateway_s_restart(mrb_state *mrb, mrb_value self)
{
  Gateway_restart(false);
  return mrb_nil_value();
}

static mrb_value
mrb_gateway_s_bootloader(mrb_state *mrb, mrb_value self)
{
  Gateway_restart(true);
  return mrb_nil_value();
}

void
mrb_picoruby_nunui_gateway_gem_init(mrb_state *mrb)
{
  struct RClass *module_Gateway = mrb_define_module_id(mrb, MRB_SYM(Gateway));

  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(status), mrb_gateway_s_status, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(password), mrb_gateway_s_password, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(espnow_key), mrb_gateway_s_espnow_key, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(start_radio), mrb_gateway_s_start_radio, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(scan), mrb_gateway_s_scan, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(start), mrb_gateway_s_start, MRB_ARGS_REQ(2));
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(take_voice), mrb_gateway_s_take_voice, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(next_event), mrb_gateway_s_next_event, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(write_line), mrb_gateway_s_write_line, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(restart), mrb_gateway_s_restart, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(bootloader), mrb_gateway_s_bootloader, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_gateway_gem_final(mrb_state *mrb)
{
}
