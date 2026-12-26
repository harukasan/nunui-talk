#pragma once
#include <stddef.h>
typedef struct stream *StreamBufferHandle_t;
size_t xStreamBufferSend(StreamBufferHandle_t stream, const void *data, size_t bytes, int wait);
size_t xStreamBufferReceive(StreamBufferHandle_t stream, void *data, size_t bytes, int wait);
int xStreamBufferReset(StreamBufferHandle_t stream);
