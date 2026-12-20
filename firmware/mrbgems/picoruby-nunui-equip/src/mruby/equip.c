#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/presym.h>
#include <mruby/string.h>

static mrb_value
mrb_equip_s__init(mrb_state *mrb, mrb_value self)
{
  mrb_int data, oe_n, sense;
  mrb_get_args(mrb, "iii", &data, &oe_n, &sense);
  int err = Equip_init((int)data, (int)oe_n, (int)sense);
  if (err < 0) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "Equip failed to start (%d)", err);
  }
  return mrb_nil_value();
}

static mrb_value
mrb_equip_s__start(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, Equip_start());
}

// Takes a String of RGB bytes, 3 for each LED.
static mrb_value
mrb_equip_s__show(mrb_state *mrb, mrb_value self)
{
  mrb_value rgb;
  mrb_get_args(mrb, "S", &rgb);
  size_t count = (size_t)RSTRING_LEN(rgb) / 3;
  return mrb_int64_value(mrb, Equip_show((const uint8_t *)RSTRING_PTR(rgb), count));
}

static mrb_value
mrb_equip_s__stop(mrb_state *mrb, mrb_value self)
{
  mrb_bool release_touch;
  mrb_get_args(mrb, "b", &release_touch);
  Equip_stop(release_touch);
  return mrb_nil_value();
}

static mrb_value
mrb_equip_s__state(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, Equip_state());
}

static mrb_value
mrb_equip_s_set_max_brightness(mrb_state *mrb, mrb_value self)
{
  mrb_int level;
  mrb_get_args(mrb, "i", &level);
  if (level < 0) level = 0;
  if (level > 255) level = 255;
  Equip_set_max_brightness((uint8_t)level);
  return mrb_int_value(mrb, level);
}

static mrb_value
mrb_equip_s_sense_mv(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, Equip_sense_mv());
}

void
mrb_picoruby_nunui_equip_gem_init(mrb_state *mrb)
{
  struct RClass *module_Equip = mrb_define_module_id(mrb, MRB_SYM(Equip));

  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(_init), mrb_equip_s__init, MRB_ARGS_REQ(3));
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(_start), mrb_equip_s__start, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(_show), mrb_equip_s__show, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(_stop), mrb_equip_s__stop, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(_state), mrb_equip_s__state, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM_E(max_brightness), mrb_equip_s_set_max_brightness, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_Equip, MRB_SYM(sense_mv), mrb_equip_s_sense_mv, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_equip_gem_final(mrb_state *mrb)
{
  Equip_stop(true);
}
