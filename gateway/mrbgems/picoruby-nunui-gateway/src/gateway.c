#include "../include/nunui_gateway.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/gateway.c"

#else

#error "picoruby-nunui-gateway supports only the mruby VM"

#endif
