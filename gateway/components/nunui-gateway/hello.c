// Broadcasts over ESP-NOW who the gateway is, so that the nui finds it. What
// goes out is in common/components/nunui-espnow/gateway_core.c.
#include <string.h>

#include "esp_check.h"
#include "esp_mac.h"
#include "esp_timer.h"

#include "gateway_internal.h"
#include "nunui_espnow.h"
#include "nunui_gateway.h"
#include "nunui_gateway_core.h"

// The nui listens for 250ms on each channel.
#define INTERVAL_US (100 * 1000)

static const char *TAG = "nunui_hello";

static esp_timer_handle_t timer = NULL;
static uint8_t key[NUNUI_GATEWAY_KEY_LEN];
static nunui_gateway_hello_t hello;

static void
send_hello(void *arg)
{
  uint8_t data[NUNUI_GATEWAY_HELLO_MAX];
  hello.relaying = relay_is_up();
  hello.number++;
  size_t len = nunui_gateway_hello_write(key, &hello, data);
  // One that fails is not worth a word: the next comes soon.
  if (len) ESPNow_broadcast(data, len);
}

void
Gateway_take_voice(bool on)
{
  hello.takes_voice = on;
}

esp_err_t
hello_start(const uint8_t *new_key, const char *ssid, uint8_t channel)
{
  if (timer) {
    // A callback that already runs may still send one with the old key.
    esp_timer_stop(timer);
  } else {
    const esp_timer_create_args_t args = { .callback = send_hello, .name = "nunui_hello" };
    ESP_RETURN_ON_ERROR(esp_timer_create(&args, &timer), TAG, "timer");
  }
  memcpy(key, new_key, sizeof(key));
  strlcpy(hello.ssid, ssid, sizeof(hello.ssid));
  hello.channel = channel;
  esp_read_mac(hello.mac, ESP_MAC_WIFI_STA);
  return esp_timer_start_periodic(timer, INTERVAL_US);
}
