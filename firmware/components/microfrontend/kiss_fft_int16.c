// kissfft in 16-bit fixed point for the frontend's FFT (fft.cc, fft_util.cc).
// esp-tflite-micro compiles kissfft only under renamed symbols (tflm_kiss_fft_*)
// for its signal library, so the plain names used here do not collide.
#include "kiss_fft.c"
#include "kiss_fftr.c"
