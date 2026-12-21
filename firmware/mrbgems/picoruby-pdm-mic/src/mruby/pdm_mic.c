#include <mruby.h>
#include <mruby/array.h>
#include <mruby/numeric.h>
#include <mruby/presym.h>
#include <mruby/string.h>

static mrb_value
mrb_pdm_mic__start(mrb_state *mrb, mrb_value self)
{
  mrb_int clk, data, rate, buffer_bytes, gain;
  mrb_get_args(mrb, "iiiii", &clk, &data, &rate, &buffer_bytes, &gain);
  int err = PDMMic_start((int)clk, (int)data, (uint32_t)rate, (size_t)buffer_bytes, (int)gain);
  if (err < 0) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "PDMMic failed to start (%d)", err);
  }
  return mrb_nil_value();
}

static mrb_value
mrb_pdm_mic_clear(mrb_state *mrb, mrb_value self)
{
  return mrb_value_from_size_t(mrb, PDMMic_clear());
}

static mrb_value
mrb_pdm_mic_read(mrb_state *mrb, mrb_value self)
{
  mrb_int max;
  mrb_get_args(mrb, "i", &max);
  if (max <= 0) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "max must be positive");
  }
  mrb_value str = mrb_str_new(mrb, NULL, max);
  size_t n = PDMMic_read((uint8_t *)RSTRING_PTR(str), (size_t)max);
  mrb_str_resize(mrb, str, (mrb_int)n);
  return str;
}

static mrb_value
mrb_pdm_mic_overflowed_p(mrb_state *mrb, mrb_value self)
{
  return mrb_bool_value(PDMMic_overflowed());
}

static mrb_value
mrb_pdm_mic_probe(mrb_state *mrb, mrb_value self)
{
  mrb_value list;
  mrb_get_args(mrb, "A", &list);
  mrb_int count = RARRAY_LEN(list);
  if (count > 12) {
    mrb_raisef(mrb, E_ARGUMENT_ERROR, "probe takes up to 12 frequencies (got %d)", (int)count);
  }
  uint32_t freqs[12];
  for (mrb_int i = 0; i < count; i++) {
    mrb_int f = mrb_as_int(mrb, mrb_ary_ref(mrb, list, i));
    if (f <= 0) {
      mrb_raisef(mrb, E_ARGUMENT_ERROR, "frequency must be positive (got %d)", (int)f);
    }
    freqs[i] = (uint32_t)f;
  }
  int err = PDMMic_probe(freqs, (int)count);
  if (err == -2) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "frequency must be below half the sample rate");
  } else if (err < 0) {
    mrb_raise(mrb, E_RUNTIME_ERROR, "PDMMic is not running");
  }
  return mrb_nil_value();
}

// Returns the levels of the probe's last 100ms block in tenths of a dB, or nil
// when no block has ended since the last call.
static mrb_value
mrb_pdm_mic_probe_levels(mrb_state *mrb, mrb_value self)
{
  static uint32_t last_seq;
  int32_t decibels[12];
  uint32_t seq = 0;
  int n = PDMMic_probe_levels(decibels, 12, &seq);
  if (n == 0 || seq == last_seq) return mrb_nil_value();
  last_seq = seq;
  mrb_value result = mrb_ary_new_capa(mrb, n);
  for (int i = 0; i < n; i++) {
    mrb_ary_push(mrb, result, mrb_fixnum_value(decibels[i]));
  }
  return result;
}

static mrb_value
mrb_pdm_mic_stop(mrb_state *mrb, mrb_value self)
{
  PDMMic_stop();
  return mrb_nil_value();
}

void
mrb_picoruby_pdm_mic_gem_init(mrb_state *mrb)
{
  struct RClass *class_PDMMic = mrb_define_class_id(mrb, MRB_SYM(PDMMic), mrb->object_class);

  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(_start), mrb_pdm_mic__start, MRB_ARGS_REQ(5));
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(read), mrb_pdm_mic_read, MRB_ARGS_REQ(1));
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(clear), mrb_pdm_mic_clear, MRB_ARGS_NONE());
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM_Q(overflowed), mrb_pdm_mic_overflowed_p, MRB_ARGS_NONE());
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(probe), mrb_pdm_mic_probe, MRB_ARGS_REQ(1));
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(probe_levels), mrb_pdm_mic_probe_levels, MRB_ARGS_NONE());
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(stop), mrb_pdm_mic_stop, MRB_ARGS_NONE());
}

void
mrb_picoruby_pdm_mic_gem_final(mrb_state *mrb)
{
  PDMMic_stop();
}
