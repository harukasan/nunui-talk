#include <string.h>

#include "mbedtls/md.h"

#include "nunui_espnow.h"
#include "nunui_gateway_core.h"

// "nunui-" at the start keeps a hello from the code (nunui_espnow.h).
#define HELLO_NAME "nunui-gw1"
#define HELLO_NAME_LEN 9
#define HELLO_FLAGS 9
#define HELLO_CHANNEL 10
#define HELLO_MAC 11
#define HELLO_NUMBER 17
#define HELLO_SSID_LEN 21
#define HELLO_SSID 22
#define HELLO_TAG_LEN 16
#define FLAG_RELAYING 0x01
#define FLAG_TAKES_VOICE 0x02

// HMAC-SHA256 of label and then data, with the shared key. The label keeps the
// things made from the same key apart.
static bool
derive(const uint8_t *key, const char *label, const void *data, size_t len, uint8_t *out)
{
  uint8_t input[96];
  size_t label_len = strlen(label);
  if (label_len + len > sizeof(input)) return false;
  memcpy(input, label, label_len);
  if (len) memcpy(input + label_len, data, len);
  const mbedtls_md_info_t *sha256 = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return sha256 && mbedtls_md_hmac(sha256, key, NUNUI_GATEWAY_KEY_LEN, input, label_len + len, out) == 0;
}

static int
digit(char c)
{
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool
nunui_gateway_key_parse(const char *hex, size_t len, uint8_t *key)
{
  if (len != NUNUI_GATEWAY_KEY_LEN * 2) return false;
  for (size_t i = 0; i < NUNUI_GATEWAY_KEY_LEN; i++) {
    int high = digit(hex[i * 2]);
    int low = digit(hex[i * 2 + 1]);
    if (high < 0 || low < 0) return false;
    key[i] = high << 4 | low;
  }
  return true;
}

bool
nunui_gateway_password(const uint8_t *key, const char *ssid, char *password)
{
  static const char digits[] = "0123456789abcdef";
  uint8_t hash[32];
  if (!derive(key, "nunui-gw wifi ", ssid, strlen(ssid), hash)) return false;
  for (size_t i = 0; i < NUNUI_GATEWAY_PASSWORD_LEN / 2; i++) {
    password[i * 2] = digits[hash[i] >> 4];
    password[i * 2 + 1] = digits[hash[i] & 0xf];
  }
  password[NUNUI_GATEWAY_PASSWORD_LEN] = '\0';
  return true;
}

bool
nunui_gateway_espnow_key(const uint8_t *key, uint8_t *espnow_key)
{
  uint8_t hash[32];
  if (!derive(key, "nunui-gw espnow", NULL, 0, hash)) return false;
  memcpy(espnow_key, hash, NUNUI_ESPNOW_KEY_LEN);
  return true;
}

size_t
nunui_gateway_hello_write(const uint8_t *key, const nunui_gateway_hello_t *hello, uint8_t *data)
{
  size_t ssid_len = strlen(hello->ssid);
  if (ssid_len == 0 || ssid_len > 32) return 0;
  memcpy(data, HELLO_NAME, HELLO_NAME_LEN);
  data[HELLO_FLAGS] = (hello->relaying ? FLAG_RELAYING : 0) | (hello->takes_voice ? FLAG_TAKES_VOICE : 0);
  data[HELLO_CHANNEL] = hello->channel;
  memcpy(data + HELLO_MAC, hello->mac, 6);
  for (int i = 0; i < 4; i++) data[HELLO_NUMBER + i] = hello->number >> (24 - i * 8);
  data[HELLO_SSID_LEN] = ssid_len;
  memcpy(data + HELLO_SSID, hello->ssid, ssid_len);
  size_t len = HELLO_SSID + ssid_len;
  uint8_t hash[32];
  if (!derive(key, "nunui-gw hello", data, len, hash)) return 0;
  memcpy(data + len, hash, HELLO_TAG_LEN);
  return len + HELLO_TAG_LEN;
}

bool
nunui_gateway_is_hello(const uint8_t *data, size_t len)
{
  return len >= HELLO_NAME_LEN && memcmp(data, HELLO_NAME, HELLO_NAME_LEN) == 0;
}

bool
nunui_gateway_hello_read(const uint8_t *key, const uint8_t *sender, const uint8_t *data, size_t len,
                         nunui_gateway_hello_t *hello)
{
  if (len < HELLO_SSID + 1 + HELLO_TAG_LEN || !nunui_gateway_is_hello(data, len)) return false;
  size_t ssid_len = data[HELLO_SSID_LEN];
  if (ssid_len == 0 || ssid_len > 32 || len != HELLO_SSID + ssid_len + HELLO_TAG_LEN) return false;
  // Another device may send on what it heard, but not under this address.
  if (memcmp(data + HELLO_MAC, sender, 6) != 0) return false;
  uint8_t hash[32];
  if (!derive(key, "nunui-gw hello", data, len - HELLO_TAG_LEN, hash)) return false;
  // In constant time, so that the time does not tell how much matched.
  uint8_t diff = 0;
  for (int i = 0; i < HELLO_TAG_LEN; i++) diff |= hash[i] ^ data[len - HELLO_TAG_LEN + i];
  if (diff) return false;

  hello->relaying = data[HELLO_FLAGS] & FLAG_RELAYING;
  hello->takes_voice = data[HELLO_FLAGS] & FLAG_TAKES_VOICE;
  hello->channel = data[HELLO_CHANNEL];
  memcpy(hello->mac, data + HELLO_MAC, 6);
  hello->number = 0;
  for (int i = 0; i < 4; i++) hello->number = hello->number << 8 | data[HELLO_NUMBER + i];
  memcpy(hello->ssid, data + HELLO_SSID, ssid_len);
  hello->ssid[ssid_len] = '\0';
  return true;
}
