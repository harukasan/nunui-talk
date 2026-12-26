// Host tests of gateway_core.c (rake test:c). The HMAC is a stand-in that keeps
// what it was given.
#include <stdio.h>
#include <string.h>

#include "mbedtls/md.h"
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
  for (int i = 0; i < 32; i++) output[i] = (unsigned char)(i * 17);
  return 0;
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
  CHECK(strcmp(password, "00112233445566778899aabbccddeeff") == 0);
  CHECK(strcmp(hmac_input, "nunui-gw wifi nunui-gw-0102") == 0);
  CHECK(hmac_keylen == 32 && memcmp(hmac_key, key, 32) == 0);
  // The longest name there can be, and one that is too long.
  CHECK(nunui_gateway_password(key, "12345678901234567890123456789012", password));
  CHECK(!nunui_gateway_password(key, "123456789012345678901234567890123456789012345678901", password));

  printf("gateway_core: %s\n", failures ? "FAILED" : "ok");
  return failures ? 1 : 0;
}
