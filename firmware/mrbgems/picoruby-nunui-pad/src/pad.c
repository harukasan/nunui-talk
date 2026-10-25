#include "../include/nunui_pad.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/pad.c"

#else

#error "picoruby-nunui-pad supports only the mruby VM"

#endif
