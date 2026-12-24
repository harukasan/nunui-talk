#pragma once
#include <stdlib.h>
#include <stdbool.h>
#define MALLOC_CAP_INTERNAL 1
#define MALLOC_CAP_8BIT 2
#define MALLOC_CAP_SPIRAM 4
static inline void *heap_caps_aligned_alloc(size_t a, size_t n, int caps) { (void)caps; return aligned_alloc(a, (n + a - 1) / a * a); }
static inline void *heap_caps_malloc(size_t n, int caps) { (void)caps; return malloc(n); }
static inline void heap_caps_free(void *p) { free(p); }
static inline bool esp_ptr_external_ram(const void *p) { (void)p; return false; }
