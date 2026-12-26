// Checks for the C tests, which count and go on.
#pragma once

#include <stdio.h>

static int checks = 0;
static int failed = 0;
#define CHECK(condition) do { \
  checks++; \
  if (!(condition)) { failed++; printf("%s:%d: %s\n", __FILE__, __LINE__, #condition); } \
} while (0)
#define CHECK_EQUAL(expected, actual) do { \
  long e = (long)(expected), a = (long)(actual); \
  checks++; \
  if (e != a) { failed++; printf("%s:%d: %s is %ld, not %ld\n", __FILE__, __LINE__, #actual, a, e); } \
} while (0)
