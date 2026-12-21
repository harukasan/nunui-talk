#ifndef NUNUI_DS_KEY_DEFINED_H_
#define NUNUI_DS_KEY_DEFINED_H_

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

// Makes the RSA key in the Digital Signature (DS) peripheral the client key of
// an SSLContext (a picorb_ssl_context_t of PicoRuby's socket gem). The key
// itself is not in the firmware's reach: `data` is the key encrypted for the
// peripheral (an esp_ds_data_t, made by tools/make-ds-key.py), and only the
// peripheral can decrypt it, with the HMAC key in the eFuse block `key_block`
// (0 to 5). The firmware has one such key, so a later call replaces it for
// every SSLContext.
// Returns NULL, or what is wrong.
const char *DSKey_set(void *ssl_context, const void *data, size_t size, int key_block);

// Signs once with the key, to check that the data and the eFuse key match and
// to time the peripheral. Returns the microseconds it took, or a negative
// value when there is no key or the peripheral refused.
long DSKey_sign_us(void);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_DS_KEY_DEFINED_H_ */
