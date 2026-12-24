#pragma once
static int host_mutex;
static inline SemaphoreHandle_t xSemaphoreCreateMutex(void) { return &host_mutex; }
static inline int xSemaphoreTake(SemaphoreHandle_t s, uint32_t t) { (void)s; (void)t; return pdTRUE; }
static inline int xSemaphoreGive(SemaphoreHandle_t s) { (void)s; return pdTRUE; }
