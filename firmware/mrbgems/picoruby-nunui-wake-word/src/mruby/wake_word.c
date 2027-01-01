#include <mruby.h>
#include <mruby/numeric.h>
#include <mruby/array.h>
#include <mruby/presym.h>
#include <mruby/string.h>

static mrb_value
mrb_wake_word_s__load(mrb_state *mrb, mrb_value klass)
{
  mrb_int slot, arena_bytes, cutoff, window;
  mrb_value model;
  mrb_get_args(mrb, "iSiii", &slot, &model, &arena_bytes, &cutoff, &window);
  if (cutoff < 0 || cutoff > 255) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "cutoff must be 0..255");
  }
  int err = WakeWord_load((int)slot, (const uint8_t *)RSTRING_PTR(model), (size_t)RSTRING_LEN(model),
                          (size_t)arena_bytes, (uint8_t)cutoff, (int)window);
  if (err < 0) {
    mrb_raisef(mrb, E_RUNTIME_ERROR, "WakeWord failed to load the model (%d)", err);
  }
  return mrb_nil_value();
}

static mrb_value
mrb_wake_word_s_unload(mrb_state *mrb, mrb_value klass)
{
  mrb_int slot;
  mrb_get_args(mrb, "i", &slot);
  WakeWord_unload((int)slot);
  return mrb_nil_value();
}

static mrb_value
mrb_wake_word_s_set_enabled(mrb_state *mrb, mrb_value klass)
{
  mrb_bool value;
  mrb_get_args(mrb, "b", &value);
  WakeWord_set_enabled(value);
  return mrb_bool_value(value);
}

static mrb_value
mrb_wake_word_s_enabled_p(mrb_state *mrb, mrb_value klass)
{
  return mrb_bool_value(WakeWord_enabled());
}

static mrb_value
mrb_wake_word_s_take_detections(mrb_state *mrb, mrb_value klass)
{
  return mrb_int64_value(mrb, WakeWord_take_detections());
}

static mrb_value
mrb_wake_word_s__take_peak(mrb_state *mrb, mrb_value klass)
{
  mrb_int slot;
  mrb_get_args(mrb, "i", &slot);
  return mrb_int64_value(mrb, WakeWord_take_peak((int)slot));
}

static mrb_value
mrb_wake_word_s_audio_bytes(mrb_state *mrb, mrb_value klass)
{
  return mrb_value_from_size_t(mrb, WakeWord_audio_bytes());
}

static mrb_value
mrb_wake_word_s_take_audio(mrb_state *mrb, mrb_value klass)
{
  mrb_int max;
  mrb_get_args(mrb, "i", &max);
  if (max < (mrb_int)sizeof(int16_t)) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "max must be 2 or more");
  }
  mrb_value pcm = mrb_str_new(mrb, NULL, max);
  size_t n = WakeWord_take_audio((int16_t *)RSTRING_PTR(pcm), (size_t)max / sizeof(int16_t));
  mrb_str_resize(mrb, pcm, (mrb_int)(n * sizeof(int16_t)));
  return pcm;
}

static mrb_value
mrb_wake_word_s_reset(mrb_state *mrb, mrb_value klass)
{
  WakeWord_reset();
  return mrb_nil_value();
}

// [runs, average_us, max_us] since the last call.
static mrb_value
mrb_wake_word_s_take_stats(mrb_state *mrb, mrb_value klass)
{
  uint32_t runs, average_us, max_us;
  WakeWord_take_stats(&runs, &average_us, &max_us);
  mrb_value stats = mrb_ary_new_capa(mrb, 3);
  mrb_ary_push(mrb, stats, mrb_uint64_value(mrb, runs));
  mrb_ary_push(mrb, stats, mrb_uint64_value(mrb, average_us));
  mrb_ary_push(mrb, stats, mrb_uint64_value(mrb, max_us));
  return stats;
}

void
mrb_picoruby_nunui_wake_word_gem_init(mrb_state *mrb)
{
  struct RClass *class_WakeWord = mrb_define_class_id(mrb, MRB_SYM(WakeWord), mrb->object_class);

  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(_load), mrb_wake_word_s__load, MRB_ARGS_REQ(5));
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(unload), mrb_wake_word_s_unload, MRB_ARGS_REQ(1));
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM_E(enabled), mrb_wake_word_s_set_enabled, MRB_ARGS_REQ(1));
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM_Q(enabled), mrb_wake_word_s_enabled_p, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(take_detections), mrb_wake_word_s_take_detections, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(_take_peak), mrb_wake_word_s__take_peak, MRB_ARGS_REQ(1));
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(audio_bytes), mrb_wake_word_s_audio_bytes, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(take_audio), mrb_wake_word_s_take_audio, MRB_ARGS_REQ(1));
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(reset), mrb_wake_word_s_reset, MRB_ARGS_NONE());
  mrb_define_class_method_id(mrb, class_WakeWord, MRB_SYM(take_stats), mrb_wake_word_s_take_stats, MRB_ARGS_NONE());
}

void
mrb_picoruby_nunui_wake_word_gem_final(mrb_state *mrb)
{
  WakeWord_unload(WAKE_WORD_SLOT_VAD);
  WakeWord_unload(WAKE_WORD_SLOT_WORD);
}
