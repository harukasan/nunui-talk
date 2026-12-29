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
mrb_pdm_mic_stop(mrb_state *mrb, mrb_value self)
{
  PDMMic_stop();
  return mrb_nil_value();
}

// ToneListener (tone_listener.h). The arguments are checked in nui/device.rb;
// these check them again only so that nothing reads past the arrays.

static bool
tone_started(mrb_state *mrb, int err)
{
  if (err == TONE_LISTENER_NO_MICROPHONE) return false;
  if (err == TONE_LISTENER_BAD_ARGUMENTS) mrb_raise(mrb, E_ARGUMENT_ERROR, "bad arguments for ToneListener");
  if (err < 0) mrb_raisef(mrb, E_RUNTIME_ERROR, "ToneListener failed to start (%d)", err);
  return true;
}

// Frequencies given group by group, and the size of each group.
static mrb_value
mrb_pdm_mic_s_tone_start(mrb_state *mrb, mrb_value klass)
{
  mrb_value freqs, sizes;
  mrb_int min_ms;
  mrb_get_args(mrb, "AAi", &freqs, &sizes, &min_ms);
  mrb_int count = RARRAY_LEN(freqs);
  mrb_int groups = RARRAY_LEN(sizes);
  if (count < 1 || count > TONE_MAX_FREQS || groups < 1 || groups > TONE_MAX_GROUPS) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "bad arguments for ToneListener");
  }
  int f[TONE_MAX_FREQS];
  int s[TONE_MAX_GROUPS];
  for (mrb_int i = 0; i < count; i++) f[i] = (int)mrb_integer(mrb_to_int(mrb, RARRAY_PTR(freqs)[i]));
  mrb_int total = 0;
  for (mrb_int i = 0; i < groups; i++) {
    s[i] = (int)mrb_integer(mrb_to_int(mrb, RARRAY_PTR(sizes)[i]));
    total += s[i];
  }
  if (total != count) mrb_raise(mrb, E_ARGUMENT_ERROR, "bad arguments for ToneListener");
  return mrb_bool_value(tone_started(mrb, ToneListener_watch(f, s, (int)groups, (int)min_ms)));
}

static mrb_value
mrb_pdm_mic_s_pitch_start(mrb_state *mrb, mrb_value klass)
{
  mrb_int lo, hi, min_ms, cents;
  mrb_get_args(mrb, "iiii", &lo, &hi, &min_ms, &cents);
  return mrb_bool_value(tone_started(mrb, ToneListener_pitch((int)lo, (int)hi, (int)min_ms, (int)cents)));
}

static mrb_value
tone_pair(mrb_state *mrb, int32_t value, uint32_t ms)
{
  mrb_value pair[2];
  pair[0] = value == TONE_NONE ? mrb_nil_value() : mrb_int_value(mrb, value);
  pair[1] = mrb_int_value(mrb, (mrb_int)ms);
  return mrb_ary_new_from_values(mrb, 2, pair);
}

// [value, ms], value nil while nothing was heard; nil when there is no event.
static mrb_value
mrb_pdm_mic_s_tone_poll(mrb_state *mrb, mrb_value klass)
{
  int32_t value;
  uint32_t ms;
  if (!ToneListener_poll(&value, &ms)) return mrb_nil_value();
  return tone_pair(mrb, value, ms);
}

// The same for the run that still goes on; nil when stopped.
static mrb_value
mrb_pdm_mic_s_tone_current(mrb_state *mrb, mrb_value klass)
{
  int32_t value;
  uint32_t ms;
  if (!ToneListener_current(&value, &ms)) return mrb_nil_value();
  return tone_pair(mrb, value, ms);
}

// Integers, in tenths (see ToneListener_levels).
static mrb_value
mrb_pdm_mic_s_tone_levels(mrb_state *mrb, mrb_value klass)
{
  int levels[TONE_MAX_FREQS];
  int count = ToneListener_levels(levels, TONE_MAX_FREQS);
  mrb_value ary = mrb_ary_new_capa(mrb, count);
  for (int i = 0; i < count; i++) mrb_ary_push(mrb, ary, mrb_int_value(mrb, levels[i]));
  return ary;
}

// [dropped events, lost samples, longest µs a window took].
static mrb_value
mrb_pdm_mic_s_tone_stats(mrb_state *mrb, mrb_value klass)
{
  uint32_t dropped, lost, took;
  ToneListener_stats(&dropped, &lost, &took);
  mrb_value v[3] = { mrb_int_value(mrb, (mrb_int)dropped), mrb_int_value(mrb, (mrb_int)lost),
                     mrb_int_value(mrb, (mrb_int)took) };
  return mrb_ary_new_from_values(mrb, 3, v);
}

static mrb_value
mrb_pdm_mic_s_tone_stop(mrb_state *mrb, mrb_value klass)
{
  ToneListener_stop();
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
  mrb_define_method_id(mrb, class_PDMMic, MRB_SYM(stop), mrb_pdm_mic_stop, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_start), mrb_pdm_mic_s_tone_start, MRB_ARGS_REQ(3));
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(pitch_start), mrb_pdm_mic_s_pitch_start, MRB_ARGS_REQ(4));
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_poll), mrb_pdm_mic_s_tone_poll, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_current), mrb_pdm_mic_s_tone_current, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_levels), mrb_pdm_mic_s_tone_levels, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_stats), mrb_pdm_mic_s_tone_stats, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_PDMMic, MRB_SYM(tone_stop), mrb_pdm_mic_s_tone_stop, MRB_ARGS_NONE());
}

void
mrb_picoruby_pdm_mic_gem_final(mrb_state *mrb)
{
  ToneListener_stop();
  PDMMic_stop();
}
