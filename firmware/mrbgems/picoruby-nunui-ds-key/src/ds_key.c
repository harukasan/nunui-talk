#include "../include/nunui_ds_key.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/ds_key.c"

#else

#error "picoruby-nunui-ds-key supports only the mruby VM"

#endif
