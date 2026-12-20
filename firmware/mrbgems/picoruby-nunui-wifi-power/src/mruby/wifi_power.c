#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/presym.h>

static mrb_value
mrb_wifi_power_s__set_save(mrb_state *mrb, mrb_value self)
{
  mrb_bool save;
  mrb_get_args(mrb, "b", &save);
  return mrb_bool_value(WiFiPower_set_save(save) == 0);
}

static mrb_value
mrb_wifi_power_s_keep_connected(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(WiFiPower_keep_connected() == 0);
}

static mrb_value
mrb_wifi_power_s_lost_p(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(WiFiPower_lost());
}

static mrb_value
mrb_wifi_power_s_reconnects(mrb_state *mrb, mrb_value self)
{
  return mrb_int64_value(mrb, WiFiPower_reconnects());
}

void
mrb_picoruby_nunui_wifi_power_gem_init(mrb_state *mrb)
{
  struct RClass *module_WiFiPower = mrb_define_module_id(mrb, MRB_SYM(WiFiPower));

  mrb_define_module_function_id(mrb, module_WiFiPower, MRB_SYM(_set_save), mrb_wifi_power_s__set_save, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_WiFiPower, MRB_SYM(keep_connected), mrb_wifi_power_s_keep_connected, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_WiFiPower, MRB_SYM_Q(lost), mrb_wifi_power_s_lost_p, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_WiFiPower, MRB_SYM(reconnects), mrb_wifi_power_s_reconnects, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_wifi_power_gem_final(mrb_state *mrb)
{
}
