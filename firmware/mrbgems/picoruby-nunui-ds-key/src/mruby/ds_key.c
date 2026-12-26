#include <mruby.h>
#include <mruby/class.h>
#include <mruby/data.h>
#include <mruby/presym.h>
#include <mruby/string.h>

// DSKey.set(ssl_context, data, key_block)
static mrb_value
mrb_ds_key_s_set(mrb_state *mrb, mrb_value self)
{
  mrb_value context;
  mrb_value data;
  mrb_int key_block;
  mrb_get_args(mrb, "oSi", &context, &data, &key_block);

  struct RClass *class_SSLContext = mrb_class_get_id(mrb, MRB_SYM(SSLContext));
  if (!mrb_obj_is_kind_of(mrb, context, class_SSLContext) || !DATA_PTR(context)) {
    mrb_raise(mrb, E_TYPE_ERROR, "DSKey.set takes an SSLContext");
  }

  const char *error = DSKey_set(DATA_PTR(context), RSTRING_PTR(data), (size_t)RSTRING_LEN(data), (int)key_block);
  if (error) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "DSKey.set: %s", error);
  }
  return mrb_nil_value();
}

// DSKey.sign_ms
static mrb_value
mrb_ds_key_s_sign_ms(mrb_state *mrb, mrb_value self)
{
  long us = DSKey_sign_us();
  if (us < 0) {
    mrb_raise(mrb, E_RUNTIME_ERROR, "DSKey.sign_ms: the DS peripheral could not sign (is the key set, and its HMAC key in the eFuse block?)");
  }
  return mrb_int_value(mrb, (mrb_int)((us + 500) / 1000));
}

void
mrb_picoruby_nunui_ds_key_gem_init(mrb_state *mrb)
{
  struct RClass *module_DSKey = mrb_define_module_id(mrb, MRB_SYM(DSKey));

  mrb_define_module_function_id(mrb, module_DSKey, MRB_SYM(set), mrb_ds_key_s_set, MRB_ARGS_REQ(3));
  mrb_define_module_function_id(mrb, module_DSKey, MRB_SYM(sign_ms), mrb_ds_key_s_sign_ms, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_ds_key_gem_final(mrb_state *mrb)
{
}
