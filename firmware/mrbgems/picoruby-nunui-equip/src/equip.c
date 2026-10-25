#include "../include/nunui_equip.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/equip.c"

#else

#error "picoruby-nunui-equip supports only the mruby VM"

#endif
