#pragma once
typedef struct task *TaskHandle_t;
int xTaskCreatePinnedToCore(void (*run)(void *), const char *name, int stack, void *arg, int priority, TaskHandle_t *task, int core);
void vTaskDelay(int ticks);
