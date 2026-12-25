#pragma once
typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define esp_err_to_name(err) ((err) == ESP_OK ? "ESP_OK" : "an error")
