# The audio frontend (log mel features) that microWakeWord models are trained
# on, vendored from TensorFlow (tensorflow/lite/experimental/microfrontend/lib,
# Apache-2.0, see LICENSE and README.md). esp-tflite-micro does not ship it.
set(lib tensorflow/lite/experimental/microfrontend/lib)
idf_component_register(
  SRCS
    "${lib}/fft.cc"
    "${lib}/fft_util.cc"
    "${lib}/filterbank.c"
    "${lib}/filterbank_util.c"
    "${lib}/frontend.c"
    "${lib}/frontend_util.c"
    "${lib}/log_lut.c"
    "${lib}/log_scale.c"
    "${lib}/log_scale_util.c"
    "${lib}/noise_reduction.c"
    "${lib}/noise_reduction_util.c"
    "${lib}/pcan_gain_control.c"
    "${lib}/pcan_gain_control_util.c"
    "${lib}/window.c"
    "${lib}/window_util.c"
    "kiss_fft_int16.c"
  INCLUDE_DIRS "."
)
# The frontend uses kissfft in 16-bit fixed point. The headers and sources come
# from esp-tflite-micro (third_party/kissfft), a dependency in idf_component.yml.
target_compile_definitions(${COMPONENT_LIB} PRIVATE FIXED_POINT=16)
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-unused-variable -Wno-sign-compare)
