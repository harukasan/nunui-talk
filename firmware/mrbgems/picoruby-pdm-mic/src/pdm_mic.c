#include "../include/pdm_mic.h"
#include "../include/tone_core.h"
#include "../include/tone_listener.h"

#if defined(PICORB_VM_MRUBY)

#include "mruby/pdm_mic.c"

#else

#error "picoruby-pdm-mic supports only the mruby VM"

#endif
