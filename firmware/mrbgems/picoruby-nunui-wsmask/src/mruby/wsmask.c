#include <stdint.h>

#include <mruby.h>
#include <mruby/presym.h>
#include <mruby/string.h>

// WebSocketMask.apply(data, key) returns a copy of data XORed with the 4-byte
// key, as RFC 6455 masks the frames that a client sends. Doing it in Ruby takes
// 1.7s for 100ms of 16kHz audio on the ESP32-S3.
static mrb_value
mrb_wsmask_s_apply(mrb_state *mrb, mrb_value self)
{
  mrb_value data, key;
  mrb_get_args(mrb, "SS", &data, &key);
  if (RSTRING_LEN(key) != 4) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "the key must be 4 bytes");
  }
  mrb_int len = RSTRING_LEN(data);
  mrb_value out = mrb_str_new(mrb, RSTRING_PTR(data), len);
  uint8_t *bytes = (uint8_t *)RSTRING_PTR(out);
  const uint8_t *k = (const uint8_t *)RSTRING_PTR(key);
  for (mrb_int i = 0; i < len; i++) {
    bytes[i] ^= k[i & 3];
  }
  return out;
}

void
mrb_picoruby_nunui_wsmask_gem_init(mrb_state *mrb)
{
  struct RClass *module_WebSocketMask = mrb_define_module_id(mrb, MRB_SYM(WebSocketMask));
  mrb_define_module_function_id(mrb, module_WebSocketMask, MRB_SYM(apply), mrb_wsmask_s_apply, MRB_ARGS_REQ(2));
}

void
mrb_picoruby_nunui_wsmask_gem_final(mrb_state *mrb)
{
}
