#include <stdio.h>

#include <mruby.h>
#include <mruby/hash.h>
#include <mruby/presym.h>
#include <mruby/string.h>

static void
set(mrb_state *mrb, mrb_value hash, const char *key, mrb_value value)
{
  mrb_hash_set(mrb, hash, mrb_str_new_cstr(mrb, key), value);
}

// Gateway.status -> Hash with String keys, ready for JSON.
static mrb_value
mrb_gateway_s_status(mrb_state *mrb, mrb_value self)
{
  gateway_status_t status;
  Gateway_get_status(&status);
  char mac[18];
  snprintf(mac, sizeof(mac), "%02x:%02x:%02x:%02x:%02x:%02x", status.mac[0], status.mac[1], status.mac[2],
           status.mac[3], status.mac[4], status.mac[5]);
  mrb_value hash = mrb_hash_new(mrb);
  set(mrb, hash, "version", mrb_str_new_cstr(mrb, status.version));
  set(mrb, hash, "mac", mrb_str_new_cstr(mrb, mac));
  set(mrb, hash, "reset_reason", mrb_str_new_cstr(mrb, status.reset_reason));
  set(mrb, hash, "free_heap", mrb_int_value(mrb, status.free_heap));
  set(mrb, hash, "min_free_heap", mrb_int_value(mrb, status.min_free_heap));
  set(mrb, hash, "largest_block", mrb_int_value(mrb, status.largest_block));
  return hash;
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
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(write_line), mrb_gateway_s_write_line, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(restart), mrb_gateway_s_restart, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Gateway, MRB_SYM(bootloader), mrb_gateway_s_bootloader, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_gateway_gem_final(mrb_state *mrb)
{
}
