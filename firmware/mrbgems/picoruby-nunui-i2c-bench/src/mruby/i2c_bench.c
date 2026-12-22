#include <mruby.h>
#include <mruby/array.h>
#include <mruby/presym.h>

static mrb_value
mrb_i2c_bench_s_setup(mrb_state *mrb, mrb_value self)
{
  mrb_bool internal;
  mrb_int sda_pin, scl_pin;
  mrb_get_args(mrb, "bii", &internal, &sda_pin, &scl_pin);
  return mrb_bool_value(I2CBench_setup(internal, (int)sda_pin, (int)scl_pin) == 0);
}

static mrb_value
mrb_i2c_bench_s_placement(mrb_state *mrb, mrb_value self)
{
  int external, internal;
  I2CBench_placement(&external, &internal);
  mrb_value pair[2] = { mrb_int_value(mrb, external), mrb_int_value(mrb, internal) };
  return mrb_ary_new_from_values(mrb, 2, pair);
}

static mrb_value
mrb_i2c_bench_s_reset(mrb_state *mrb, mrb_value self)
{
  I2CBench_reset();
  return mrb_nil_value();
}

static mrb_value
mrb_i2c_bench_s_once(mrb_state *mrb, mrb_value self)
{
  mrb_int path;
  mrb_get_args(mrb, "i", &path);
  I2CBench_once((i2c_bench_path_t)path);
  return mrb_nil_value();
}

static mrb_value
mrb_i2c_bench_s_loop(mrb_state *mrb, mrb_value self)
{
  mrb_int path, count;
  mrb_get_args(mrb, "ii", &path, &count);
  I2CBench_loop((i2c_bench_path_t)path, (int)count);
  return mrb_nil_value();
}

static mrb_value
mrb_i2c_bench_s_start(mrb_state *mrb, mrb_value self)
{
  I2CBench_start();
  return mrb_nil_value();
}

static mrb_value
mrb_i2c_bench_s_stop(mrb_state *mrb, mrb_value self)
{
  I2CBench_stop();
  return mrb_nil_value();
}

// [count, errors, min, median, p90, max, mean], the times in CPU cycles.
static mrb_value
mrb_i2c_bench_s_result(mrb_state *mrb, mrb_value self)
{
  i2c_bench_result_t r = I2CBench_result();
  mrb_value values[7] = {
    mrb_int_value(mrb, r.count),
    mrb_int_value(mrb, r.errors),
    mrb_int_value(mrb, (mrb_int)r.min),
    mrb_int_value(mrb, (mrb_int)r.median),
    mrb_int_value(mrb, (mrb_int)r.p90),
    mrb_int_value(mrb, (mrb_int)r.max),
    mrb_int_value(mrb, (mrb_int)r.mean),
  };
  return mrb_ary_new_from_values(mrb, 7, values);
}

void
mrb_picoruby_nunui_i2c_bench_gem_init(mrb_state *mrb)
{
  struct RClass *module_I2CBench = mrb_define_module_id(mrb, MRB_SYM(I2CBench));

  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(setup), mrb_i2c_bench_s_setup, MRB_ARGS_REQ(3));
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(placement), mrb_i2c_bench_s_placement, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(reset), mrb_i2c_bench_s_reset, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(once), mrb_i2c_bench_s_once, MRB_ARGS_REQ(1));
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(loop), mrb_i2c_bench_s_loop, MRB_ARGS_REQ(2));
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(start), mrb_i2c_bench_s_start, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(stop), mrb_i2c_bench_s_stop, MRB_ARGS_NONE());
  mrb_define_module_function_id(mrb, module_I2CBench, MRB_SYM(result), mrb_i2c_bench_s_result, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_i2c_bench_gem_final(mrb_state *mrb)
{
}
