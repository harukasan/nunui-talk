#include "../include/wake_word.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/wake_word.c"

#else

#error "picoruby-nunui-wake-word supports only the mruby VM"

#endif
