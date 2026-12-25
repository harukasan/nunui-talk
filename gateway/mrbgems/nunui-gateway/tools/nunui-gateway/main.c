// Starts the VM and runs tools/mrblib/app.rb, which calls NunuiGateway.main(ARGV).
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "picoruby.h"
#include "mruby_compiler.h"

// The bytecode of tools/mrblib/app.rb (see mrbgem.rake).
extern const uint8_t nunui_gateway_app[];

#ifndef HEAP_SIZE
#define HEAP_SIZE (1024 * 2000)
#endif

#if defined(PICORB_ALLOC_ESTALLOC)
static uint8_t heap_pool[HEAP_SIZE] __attribute__((aligned(16)));
#endif

// picoruby-machine reads these.
volatile sig_atomic_t sigint_status = 0;
int exit_status = 0;

extern mrb_state *global_mrb; /* defined in mruby-compiler (ccontext.c) */

static void
on_signal(int signum)
{
  // MACHINE_SIGINT_RECEIVED: Machine.poll_signal answers :INT, and a blocked
  // sleep raises Interrupt.
  if (signum == SIGINT || signum == SIGTERM) sigint_status = 2;
}

int
main(int argc, char **argv)
{
  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = on_signal;
  sigemptyset(&sa.sa_mask);
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);
  signal(SIGPIPE, SIG_IGN);

#if defined(PICORB_ALLOC_ESTALLOC)
  mrb_state *mrb = mrb_open_with_custom_alloc(heap_pool, HEAP_SIZE);
#else
  mrb_state *mrb = mrb_open();
#endif
  if (MRB_OPEN_FAILURE(mrb)) {
    fprintf(stderr, "nunui-gateway: mrb_open failed\n");
    mrb_print_error(mrb);
    mrb_close(mrb);
    return 1;
  }
  global_mrb = mrb;
  mrb_value args = mrb_ary_new_capa(mrb, argc);
  for (int i = 1; i < argc; i++) mrb_ary_push(mrb, args, mrb_str_new_cstr(mrb, argv[i]));
  mrb_define_global_const(mrb, "ARGV", args);

  int ret = 0;
  mrc_irep *irep = mrb_read_irep(mrb, nunui_gateway_app);
  mrc_ccontext *cc = mrc_ccontext_new(mrb);
  mrb_value name = mrb_str_new_cstr(mrb, "nunui-gateway");
  mrb_value task = mrc_create_task(cc, irep, name, mrb_nil_value(), mrb_obj_value(mrb->top_self));
  if (mrb_nil_p(task)) {
    fprintf(stderr, "nunui-gateway: could not start\n");
    ret = 1;
  } else {
    mrb_task_run(mrb);
  }
  mrb_close(mrb);
  mrc_ccontext_free(cc);
  return ret;
}
