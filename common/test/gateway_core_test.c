// Host tests of gateway_core.c (rake test:c). The HMAC is a stand-in that keeps
// what it was given, and whose result depends on all of it.
#include <stdio.h>
#include <string.h>

#include "mbedtls/md.h"
#include "nunui_espnow.h"
#include "nunui_gateway_core.h"

static int failures;

#define CHECK(cond)                                                                                                    \
  do {                                                                                                                 \
    if (!(cond)) {                                                                                                     \
      failures++;                                                                                                      \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);                                                           \
    }                                                                                                                  \
  } while (0)

static unsigned char hmac_key[64];
static size_t hmac_keylen;
static char hmac_input[128];
static unsigned char hmac_output[32];

const mbedtls_md_info_t *
mbedtls_md_info_from_type(mbedtls_md_type_t type)
{
  static const mbedtls_md_info_t info;
  return type == MBEDTLS_MD_SHA256 ? &info : NULL;
}

int
mbedtls_md_hmac(const mbedtls_md_info_t *info, const unsigned char *key, size_t keylen, const unsigned char *input,
                size_t ilen, unsigned char *output)
{
  (void)info;
  memcpy(hmac_key, key, keylen);
  hmac_keylen = keylen;
  memcpy(hmac_input, input, ilen);
  hmac_input[ilen] = '\0';
  uint32_t h = 2166136261u;
  for (size_t i = 0; i < keylen; i++) h = (h ^ key[i]) * 16777619u;
  for (size_t i = 0; i < ilen; i++) h = (h ^ input[i]) * 16777619u;
  for (int i = 0; i < 32; i++) {
    h = (h ^ (uint32_t)i) * 16777619u;
    output[i] = (unsigned char)(h >> 24);
  }
  memcpy(hmac_output, output, 32);
  return 0;
}

static void
test_hello(const uint8_t *key)
{
  static const uint8_t mac[6] = { 2, 0, 0, 0, 0, 1 };
  static const uint8_t other[6] = { 2, 0, 0, 0, 0, 2 };
  nunui_gateway_hello_t hello = { .relaying = true, .channel = 6, .number = 0x01020304, .ssid = "nunui-gw-0102" };
  memcpy(hello.mac, mac, 6);
  uint8_t data[NUNUI_GATEWAY_HELLO_MAX];
  size_t len = nunui_gateway_hello_write(key, &hello, data);
  CHECK(len == 22 + 13 + 16);
  // As docs/espnow.md has it.
  CHECK(memcmp(data, "nunui-gw1\x01\x06\x02\0\0\0\0\x01\x01\x02\x03\x04\x0dnunui-gw-0102", 35) == 0);
  // The firmware's own messages, which never reach a code.
  CHECK(memcmp(data, NUNUI_ESPNOW_OWN_PREFIX, strlen(NUNUI_ESPNOW_OWN_PREFIX)) == 0);

  nunui_gateway_hello_t heard;
  CHECK(nunui_gateway_hello_read(key, mac, data, len, &heard));
  CHECK(heard.relaying && !heard.takes_voice && heard.channel == 6 && heard.number == 0x01020304);
  CHECK(memcmp(heard.mac, mac, 6) == 0 && strcmp(heard.ssid, "nunui-gw-0102") == 0);

  CHECK(!nunui_gateway_hello_read(key, other, data, len, &heard));
  uint8_t wrong_key[NUNUI_GATEWAY_KEY_LEN] = { 1 };
  CHECK(!nunui_gateway_hello_read(wrong_key, mac, data, len, &heard));
  for (size_t i = 0; i < len; i++) {
    CHECK(!nunui_gateway_hello_read(key, mac, data, i, &heard));
    data[i] ^= 1;
    CHECK(!nunui_gateway_hello_read(key, mac, data, len, &heard));
    data[i] ^= 1;
  }

  strcpy(hello.ssid, "12345678901234567890123456789012");
  hello.relaying = false;
  hello.takes_voice = true;
  len = nunui_gateway_hello_write(key, &hello, data);
  CHECK(len == NUNUI_GATEWAY_HELLO_MAX);
  CHECK(nunui_gateway_hello_read(key, mac, data, len, &heard));
  CHECK(data[9] == 0x02);
  CHECK(!heard.relaying && heard.takes_voice && strcmp(heard.ssid, hello.ssid) == 0);
  hello.ssid[0] = '\0';
  CHECK(nunui_gateway_hello_write(key, &hello, data) == 0);
}

int
main(void)
{
  static const char hex[] = "00112233445566778899aAbBcCdDeEfF000102030405060708090a0b0c0d0e0f";
  uint8_t key[NUNUI_GATEWAY_KEY_LEN];
  CHECK(nunui_gateway_key_parse(hex, 64, key));
  CHECK(key[0] == 0x00 && key[1] == 0x11 && key[10] == 0xaa && key[15] == 0xff && key[31] == 0x0f);
  CHECK(!nunui_gateway_key_parse(hex, 63, key));
  CHECK(!nunui_gateway_key_parse("g0112233445566778899aabbccddeeff000102030405060708090a0b0c0d0e0f", 64, key));
  CHECK(!nunui_gateway_key_parse("", 0, key));

  char password[NUNUI_GATEWAY_PASSWORD_LEN + 1];
  CHECK(nunui_gateway_password(key, "nunui-gw-0102", password));
  char expected[NUNUI_GATEWAY_PASSWORD_LEN + 1];
  for (int i = 0; i < 16; i++) sprintf(expected + i * 2, "%02x", hmac_output[i]);
  CHECK(strcmp(password, expected) == 0);
  CHECK(strcmp(hmac_input, "nunui-gw wifi nunui-gw-0102") == 0);
  CHECK(hmac_keylen == 32 && memcmp(hmac_key, key, 32) == 0);
  // The longest name there can be, and one that is too long.
  CHECK(nunui_gateway_password(key, "12345678901234567890123456789012", password));
  CHECK(!nunui_gateway_password(key, "123456789012345678901234567890123456789012345678901"
                                    "1234567890123456789012345678901234567890", password));

  uint8_t espnow_key[NUNUI_ESPNOW_KEY_LEN];
  CHECK(nunui_gateway_espnow_key(key, espnow_key));
  CHECK(strcmp(hmac_input, "nunui-gw espnow") == 0 && memcmp(espnow_key, hmac_output, 16) == 0);

  test_hello(key);

  printf("gateway_core: %s\n", failures ? "FAILED" : "ok");
  return failures ? 1 : 0;
}
