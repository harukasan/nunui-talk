#!/bin/bash
# Builds wake-host: the firmware's wake_word.cc, the vendored microfrontend and
# TFLite Micro's reference kernels, for the PC, with stand-ins for ESP-IDF.
# TFLM comes from the firmware build (managed_components, after `rake build`),
# or set TFLM to an esp-tflite-micro checkout.
set -euo pipefail
cd "$(dirname "$0")"
F=$(cd ../../../firmware && pwd)
T=${TFLM:-$F/managed_components/espressif__esp-tflite-micro}
[ -d "$T/tensorflow" ] || { echo "esp-tflite-micro not found at $T: run rake build in firmware/, or set TFLM" >&2; exit 1; }
INC="-I shim -I $T -I $T/third_party/flatbuffers/include -I $T/third_party/kissfft -I $F/components/microfrontend -I $F/mrbgems/picoruby-nunui-wake-word/include"
DEFS="-DTF_LITE_STATIC_MEMORY -DFLATBUFFERS_LOCALE_INDEPENDENT=0 -DFIXED_POINT=16"
SKIP="_test\.cc|/examples/|/esp/|esp_nn|/tools/|/python/|/testing/|/benchmarks/|test_helper|fake_micro_context|/integration_tests/|mock_micro_graph|kernel_runner"
SRCS=$(cd "$T" && find tensorflow -name "*.cc" | grep -v -E "$SKIP" | sed "s|^|$T/|")
SRCS="$SRCS $(ls "$F"/components/microfrontend/tensorflow/lite/experimental/microfrontend/lib/*.c*)"
SRCS="$SRCS $F/components/microfrontend/kiss_fft_int16.c $F/components/nunui/wake_word.cc $F/components/nunui/wake_audio.c main.cc"
mkdir -p obj
objs=""
: > obj/jobs.txt
for s in $SRCS; do
  o=obj/$(echo "$s" | tr '/' '_').o
  objs="$objs $o"
  if [ ! -f "$o" ] || [ "$s" -nt "$o" ]; then
    case "$s" in
      *.c) echo "cc -O2 $DEFS $INC -c $s -o $o" ;;
      *) echo "c++ -O2 -std=gnu++17 -fno-exceptions -fno-rtti $DEFS $INC -c $s -o $o" ;;
    esac >> obj/jobs.txt
  fi
done
xargs -P "$(nproc 2>/dev/null || echo 4)" -I{} sh -c '{}' < obj/jobs.txt
c++ -o wake-host $objs -lm
echo "built $(pwd)/wake-host"
