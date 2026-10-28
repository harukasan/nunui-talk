#include "../include/nunui_wifi_power.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/wifi_power.c"

#else

#error "picoruby-nunui-wifi-power supports only the mruby VM"

#endif
