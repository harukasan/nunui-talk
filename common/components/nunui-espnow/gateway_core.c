#include <string.h>

#include "mbedtls/md.h"

#include "nunui_gateway_core.h"

// HMAC-SHA256 of label and then text, with the shared key.
static bool
derive(const uint8_t *key, const char *label, const char *text, uint8_t *out)
{
  uint8_t input[64];
  size_t label_len = strlen(label);
  size_t text_len = strlen(text);
  if (label_len + text_len > sizeof(input)) return false;
  memcpy(input, label, label_len);
  memcpy(input + label_len, text, text_len);
  const mbedtls_md_info_t *sha256 = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return sha256 && mbedtls_md_hmac(sha256, key, NUNUI_GATEWAY_KEY_LEN, input, label_len + text_len, out) == 0;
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
  if (!derive(key, "nunui-gw wifi ", ssid, hash)) return false;
  for (size_t i = 0; i < NUNUI_GATEWAY_PASSWORD_LEN / 2; i++) {
    password[i * 2] = digits[hash[i] >> 4];
    password[i * 2 + 1] = digits[hash[i] & 0xf];
  }
  password[NUNUI_GATEWAY_PASSWORD_LEN] = '\0';
  return true;
}
