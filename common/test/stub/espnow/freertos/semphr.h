#pragma once
#define portMAX_DELAY 0xffffffffu
typedef struct semaphore *SemaphoreHandle_t;
SemaphoreHandle_t xSemaphoreCreateMutex(void);
int xSemaphoreTake(SemaphoreHandle_t semaphore, uint32_t wait);
int xSemaphoreGive(SemaphoreHandle_t semaphore);
