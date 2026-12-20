#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/presym.h>

static mrb_value
mrb_pad_s__touch_start(mrb_state *mrb, mrb_value self)
{
  mrb_int mask;
  mrb_get_args(mrb, "i", &mask);
  int err = Pad_touch_start((uint32_t)mask);
  if (err < 0) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "Pad failed to start touch (%d)", err);
  }
  return mrb_nil_value();
}

static mrb_value
mrb_pad_s_touch_stop(mrb_state *mrb, mrb_value self)
{
  Pad_touch_stop();
  return mrb_nil_value();
}

static mrb_value
mrb_pad_s_touch(mrb_state *mrb, mrb_value self)
{
  mrb_int pin;
  mrb_get_args(mrb, "i", &pin);
  uint32_t value;
  if (Pad_touch_read((int)pin, &value) < 0) return mrb_nil_value();
  return mrb_uint64_value(mrb, value);
}

static mrb_value
mrb_pad_s__read_mv(mrb_state *mrb, mrb_value self)
{
  mrb_int pin, pull;
  mrb_get_args(mrb, "ii", &pin, &pull);
  int mv = Pad_read_mv((int)pin, (pad_pull_t)pull);
  if (mv < 0) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "Pad failed to read G%d (%d)", (int)pin, mv);
  }
  return mrb_int64_value(mrb, mv);
}

void
mrb_picoruby_nunui_pad_gem_init(mrb_state *mrb)
{
  struct RClass *module_Pad = mrb_define_module_id(mrb, MRB_SYM(Pad));

  mrb_define_module_function_id(mrb, module_Pad, MRB_SYM(_touch_start), mrb_pad_s__touch_start, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Pad, MRB_SYM(touch_stop), mrb_pad_s_touch_stop, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Pad, MRB_SYM(touch), mrb_pad_s_touch, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Pad, MRB_SYM(_read_mv), mrb_pad_s__read_mv, MRB_ARGS_REQ(2));
}

void
mrb_picoruby_nunui_pad_gem_final(mrb_state *mrb)
{
  Pad_touch_stop();
}
