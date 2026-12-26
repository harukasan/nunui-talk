#pragma once
#include "freertos/stream_buffer.h"
StreamBufferHandle_t xStreamBufferCreateWithCaps(size_t size, size_t trigger, int caps);
