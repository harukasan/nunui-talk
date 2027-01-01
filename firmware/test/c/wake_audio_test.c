// Host tests of components/nunui/wake_audio.c (rake test:c).
#include <stdio.h>

#include "wake_audio.h"

#define CAPACITY 10

static int checks, failures;

#define CHECK(cond, ...) do { \
  checks++; \
  if (!(cond)) { failures++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } \
} while (0)

static int16_t buf[CAPACITY];
static WakeAudio audio;

// Adds the samples from..to-1, in pieces of `piece`.
static void
add(int from, int to, int piece)
{
  int16_t samples[64];
  while (from < to) {
    int n = to - from < piece ? to - from : piece;
    for (int i = 0; i < n; i++) samples[i] = (int16_t)(from + i);
    WakeAudio_add(&audio, samples, (size_t)n);
    from += n;
  }
}

// Takes all in pieces of `piece`, which must be from..to-1.
static void
expect(int from, int to, size_t piece)
{
  int16_t out[64];
  size_t n;
  CHECK(WakeAudio_left(&audio) == (size_t)(to - from), "left %zu, not %d", WakeAudio_left(&audio), to - from);
  while ((n = WakeAudio_take(&audio, out, piece)) > 0) {
    CHECK(n <= piece, "took %zu of %zu", n, piece);
    for (size_t i = 0; i < n; i++, from++) CHECK(out[i] == from, "sample %d, not %d", out[i], from);
  }
  CHECK(from == to, "ended at %d, not %d", from, to);
}

int
main(void)
{
  WakeAudio_init(&audio, buf, CAPACITY);
  add(0, 4, 4);
  CHECK(WakeAudio_left(&audio) == 0, "gives the sound before the word was heard");

  // What came before the word, and nothing that came after.
  WakeAudio_hold(&audio);
  add(4, 20, 3);
  expect(0, 4, 3);
  CHECK(WakeAudio_left(&audio) == 0, "gives it twice");

  // Only the newest, however the pieces wrap around, or larger than it all.
  for (int piece = 1; piece <= 25; piece++) {
    for (int take = 1; take <= 11; take++) {
      WakeAudio_clear(&audio);
      add(0, 57, piece);
      WakeAudio_hold(&audio);
      expect(47, 57, (size_t)take);
    }
  }

  WakeAudio_clear(&audio);
  WakeAudio_hold(&audio);
  CHECK(WakeAudio_left(&audio) == 0, "clear keeps something");

  // Without memory for it.
  WakeAudio_init(&audio, NULL, CAPACITY);
  add(0, 4, 4);
  WakeAudio_hold(&audio);
  expect(0, 0, 4);

  printf("wake_audio: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
