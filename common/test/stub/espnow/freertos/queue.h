#pragma once
typedef struct queue *QueueHandle_t;
QueueHandle_t xQueueCreate(int length, int size);
int xQueueSend(QueueHandle_t queue, const void *item, int wait);
int xQueueReceive(QueueHandle_t queue, void *item, int wait);
