#include <mruby.h>
#include <mruby/array.h>
#include <mruby/presym.h>
#include <mruby/variable.h>

static mrb_int
integer_iv(mrb_state *mrb, mrb_value obj, mrb_sym name)
{
  mrb_value v = mrb_iv_get(mrb, obj, name);
  if (!mrb_integer_p(v)) {
    mrb_raise(mrb, E_TYPE_ERROR, "an I2C is expected");
  }
  return mrb_integer(v);
}

// MMA8451Q.new(i2c)
static mrb_value
mrb_mma8451q_initialize(mrb_state *mrb, mrb_value self)
{
  mrb_value i2c;
  mrb_get_args(mrb, "o", &i2c);
  integer_iv(mrb, i2c, MRB_IVSYM(unit_num));
  integer_iv(mrb, i2c, MRB_IVSYM(timeout));
  mrb_iv_set(mrb, self, MRB_IVSYM(i2c), i2c);
  return self;
}

// MMA8451Q#acceleration returns [x, y, z] in mg, in 0.7ms on the ESP32-S3.
// The same in Ruby, with I2C#read, takes 1.6ms, or 2.7ms with a block, of which
// the bus is only 0.2ms.
static mrb_value
mrb_mma8451q_acceleration(mrb_state *mrb, mrb_value self)
{
  mrb_value i2c = mrb_iv_get(mrb, self, MRB_IVSYM(i2c));
  int unit_num = (int)integer_iv(mrb, i2c, MRB_IVSYM(unit_num));
  uint32_t timeout_us = (uint32_t)integer_iv(mrb, i2c, MRB_IVSYM(timeout)) * 1000;

  int32_t xyz[3];
  if (MMA8451Q_read_mg(unit_num, timeout_us, xyz) != 0) {
    mrb_raise(mrb, mrb_exc_get_id(mrb, MRB_SYM(IOError)), "MMA8451Q read failed");
  }
  mrb_value values[3] = {
    mrb_int_value(mrb, xyz[0]),
    mrb_int_value(mrb, xyz[1]),
    mrb_int_value(mrb, xyz[2]),
  };
  return mrb_ary_new_from_values(mrb, 3, values);
}

void
mrb_picoruby_nunui_mma8451q_gem_init(mrb_state *mrb)
{
  struct RClass *class_MMA8451Q = mrb_define_class_id(mrb, MRB_SYM(MMA8451Q), mrb->object_class);
  mrb_define_method_id(mrb, class_MMA8451Q, MRB_SYM(initialize), mrb_mma8451q_initialize, MRB_ARGS_REQ(1));
  mrb_define_method_id(mrb, class_MMA8451Q, MRB_SYM(acceleration), mrb_mma8451q_acceleration, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_mma8451q_gem_final(mrb_state *mrb)
{
}
