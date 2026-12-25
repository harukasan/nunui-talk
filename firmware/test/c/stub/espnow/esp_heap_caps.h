#pragma once
#include <stdlib.h>
#define MALLOC_CAP_SPIRAM 1
#define MALLOC_CAP_DEFAULT 2
#define heap_caps_malloc_prefer(size, num, ...) malloc(size)
