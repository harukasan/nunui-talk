#include "../include/nunui_espnow.h"
#include "../include/nunui_gateway_core.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/espnow.c"

#else

#error "picoruby-nunui-espnow supports only the mruby VM"

#endif
