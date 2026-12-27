/*
 * A virtual clock for the simulator (server/wasm/sim-worker.rb).
 *
 * On Emscripten, mruby-task has no ticker: the browser build calls mrb_tick
 * from setInterval. A Worker runs the program in one synchronous call, so
 * nothing would tick and a sleeping task would never wake. When every task
 * waits, the scheduler calls mrb_hal_task_idle_cpu, which sleeps one tick with
 * usleep. This file defines usleep, which the linker takes instead of libc's,
 * to tick at once instead of waiting: sleep_ms advances the virtual clock and
 * returns without real time passing. While a task runs, no tick comes, so a
 * task is switched only when it sleeps or waits, never by the timeslice.
 */
#include <mruby.h>
#include <mruby/presym.h>
#include <unistd.h>
#include "task_hal.h"

static mrb_state *sim_mrb;
static mrb_int sim_ticks;

int
usleep(useconds_t usec)
{
  (void)usec;
  if (sim_mrb) {
    sim_ticks++;
    mrb_tick(sim_mrb);
  }
  return 0;
}

/* SimClock.ms: the virtual milliseconds since the program started. */
static mrb_value
sim_clock_ms(mrb_state *mrb, mrb_value self)
{
  (void)self;
  return mrb_int_value(mrb, sim_ticks * MRB_TICK_UNIT);
}

void
mrb_nunui_sim_clock_gem_init(mrb_state *mrb)
{
  sim_mrb = mrb;
  sim_ticks = 0;
  struct RClass *clock = mrb_define_module(mrb, "SimClock");
  mrb_define_module_function(mrb, clock, "ms", sim_clock_ms, MRB_ARGS_NONE());
}

void
mrb_nunui_sim_clock_gem_final(mrb_state *mrb)
{
  (void)mrb;
  sim_mrb = NULL;
}
