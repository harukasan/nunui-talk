// ESP32-S3 port of picoruby-nunui-ds-key: the TLS client key in the Digital
// Signature (DS) peripheral.
#include "nunui_ds_key.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "esp_ds.h"
#include "esp_ds/esp_rsa_sign_alt.h"
#include "esp_timer.h"
#include "mbedtls/md.h"
#include "mbedtls/pk.h"
#include "mbedtls/rsa.h"

// In PicoRuby's socket port for the ESP32 (vendor/patches/picoruby).
struct picorb_ssl_context;
void *SSLContext_client_key(struct picorb_ssl_context *ctx);
bool SSLContext_client_key_ready(struct picorb_ssl_context *ctx);

// ESP-IDF's esp_ds_rsa_sign keeps a pointer to the one key it signs with, so
// the data stays here. The RSA context only tells it the padding (PKCS#1 v1.5,
// as TLS 1.2 signs).
static esp_ds_data_t s_data;
static mbedtls_rsa_context s_rsa;
static bool s_rsa_ready;
static bool s_set;

const char *
DSKey_set(void *ssl_context, const void *data, size_t size, int key_block)
{
  if (!ssl_context || !data) return "no SSLContext or data";
  if (size != sizeof(esp_ds_data_t)) return "the data is not a DS key of this chip (wrong size)";
  if (key_block < 0 || key_block > 5) return "the key block is 0 to 5";

  // The data begins with the words of the key minus one, as the peripheral
  // counts. Check it before the key that is set now is replaced.
  uint32_t rsa_length;
  memcpy(&rsa_length, data, sizeof(rsa_length));
  unsigned bits = (rsa_length + 1) * 32;
  if (bits != 2048 && bits != 3072 && bits != 4096) return "the data is not a DS key (RSA 2048, 3072 or 4096)";

  s_set = false;
  memcpy(&s_data, data, sizeof(s_data));

  esp_ds_data_ctx_t context = {
    .esp_ds_data = &s_data,
    .efuse_key_id = (uint8_t)key_block,
    .rsa_length_bits = (uint16_t)bits,
  };
  if (esp_ds_init_data_ctx(&context) != ESP_OK) return "esp_ds_init_data_ctx failed";
  // ESP-IDF holds this lock from here until the handshake ends, for tasks that
  // sign with different keys. This firmware has one key, which stays set.
  esp_ds_release_ds_lock();

  if (!s_rsa_ready) {
    mbedtls_rsa_init(&s_rsa);
    s_rsa_ready = true;
  }
  mbedtls_pk_context *pk = SSLContext_client_key(ssl_context);
  mbedtls_pk_free(pk);
  mbedtls_pk_init(pk);
  if (mbedtls_pk_setup_rsa_alt(pk, &s_rsa, NULL, esp_ds_rsa_sign, esp_ds_get_keylen) != 0) {
    return "mbedtls_pk_setup_rsa_alt failed";
  }
  if (!SSLContext_client_key_ready(ssl_context)) return "mbedtls_ssl_conf_own_cert failed";
  s_set = true;
  return NULL;
}

long
DSKey_sign_us(void)
{
  if (!s_set) return -1;
  // The largest signature, of RSA 4096.
  static uint32_t signature[512 / 4];
  unsigned char hash[32];
  memset(hash, 0x5a, sizeof(hash));
  int64_t started = esp_timer_get_time();
  if (esp_ds_rsa_sign(&s_rsa, NULL, NULL, MBEDTLS_MD_SHA256, sizeof(hash), hash, (unsigned char *)signature) != 0) return -1;
  return (long)(esp_timer_get_time() - started);
}
