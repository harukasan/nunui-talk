#include "../include/nunui_i2c_bench.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/i2c_bench.c"

#else

#error "picoruby-nunui-i2c-bench supports only the mruby VM"

#endif
