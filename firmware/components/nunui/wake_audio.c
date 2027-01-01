#include "wake_audio.h"

#include <string.h>

void
WakeAudio_init(WakeAudio *a, int16_t *buf, size_t capacity)
{
  memset(a, 0, sizeof(*a));
  a->buf = buf;
  a->capacity = buf ? capacity : 0;
}

void
WakeAudio_add(WakeAudio *a, const int16_t *samples, size_t count)
{
  if (a->held || a->capacity == 0) return;
  if (count > a->capacity) {
    samples += count - a->capacity;
    count = a->capacity;
  }
  size_t first = a->capacity - a->next;
  if (first > count) first = count;
  memcpy(a->buf + a->next, samples, first * sizeof(int16_t));
  memcpy(a->buf, samples + first, (count - first) * sizeof(int16_t));
  a->next = (a->next + count) % a->capacity;
  a->count += count;
  if (a->count > a->capacity) a->count = a->capacity;
}

void
WakeAudio_hold(WakeAudio *a)
{
  a->held = true;
}

void
WakeAudio_clear(WakeAudio *a)
{
  a->next = 0;
  a->count = 0;
  a->held = false;
}

size_t
WakeAudio_left(const WakeAudio *a)
{
  return a->held ? a->count : 0;
}

size_t
WakeAudio_take(WakeAudio *a, int16_t *out, size_t max)
{
  size_t n = WakeAudio_left(a);
  if (n > max) n = max;
  if (n == 0) return 0;
  size_t start = (a->next + a->capacity - a->count) % a->capacity;
  size_t first = a->capacity - start;
  if (first > n) first = n;
  memcpy(out, a->buf + start, first * sizeof(int16_t));
  memcpy(out + first, a->buf, (n - first) * sizeof(int16_t));
  a->count -= n;
  return n;
}
