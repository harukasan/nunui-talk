#pragma once
// What ssl_socket.c uses of mbedTLS. The test drives the functions that do
// anything (ssl_socket_test.c); the rest answer that all is well.
#include <stdbool.h>
#include <stddef.h>

#define MBEDTLS_ERR_SSL_WANT_READ -0x6900
#define MBEDTLS_ERR_SSL_WANT_WRITE -0x6880
#define MBEDTLS_ERR_SSL_TIMEOUT -0x6800
#define MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY -0x7880
#define MBEDTLS_ERR_SSL_ALLOC_FAILED -0x7F00
#define MBEDTLS_ERR_SSL_INTERNAL_ERROR -0x6C00
#define MBEDTLS_ERR_NET_SOCKET_FAILED -0x0042
#define MBEDTLS_ERR_NET_UNKNOWN_HOST -0x0052
#define MBEDTLS_ERR_NET_CONNECT_FAILED -0x0044
#define MBEDTLS_ERR_NET_CONN_RESET -0x0050
#define MBEDTLS_NET_PROTO_TCP 0
#define MBEDTLS_SSL_IS_CLIENT 0
#define MBEDTLS_SSL_TRANSPORT_STREAM 0
#define MBEDTLS_SSL_PRESET_DEFAULT 0
#define MBEDTLS_SSL_VERIFY_NONE 0
#define MBEDTLS_SSL_VERIFY_REQUIRED 2

typedef struct { int fd; } mbedtls_net_context;
typedef struct { int unused; } mbedtls_ssl_config, mbedtls_entropy_context, mbedtls_ctr_drbg_context, mbedtls_x509_crt,
  mbedtls_pk_context;
typedef int mbedtls_ssl_send_t(void *ctx, const unsigned char *buf, size_t len);
typedef int mbedtls_ssl_recv_t(void *ctx, unsigned char *buf, size_t len);
typedef struct {
  void *bio;
  mbedtls_ssl_send_t *send;
  mbedtls_ssl_recv_t *recv;
  bool hello; // Whether the ClientHello has gone out
  int got;  // Bytes of the handshake or of the record so far
  int sent; // Bytes of the record so far
} mbedtls_ssl_context;

int mbedtls_net_send(void *ctx, const unsigned char *buf, size_t len);
int mbedtls_net_recv(void *ctx, unsigned char *buf, size_t len);
int mbedtls_ssl_handshake(mbedtls_ssl_context *ssl);
int mbedtls_ssl_read(mbedtls_ssl_context *ssl, unsigned char *buf, size_t len);
int mbedtls_ssl_write(mbedtls_ssl_context *ssl, const unsigned char *buf, size_t len);
void mbedtls_ssl_set_bio(mbedtls_ssl_context *ssl, void *bio, mbedtls_ssl_send_t *send, mbedtls_ssl_recv_t *recv,
                         void *recv_timeout);
void mbedtls_strerror(int ret, char *buf, size_t len);

#define mbedtls_net_init(ctx) ((ctx)->fd = -1)
#define mbedtls_net_free(ctx) ((ctx)->fd = -1)
#define mbedtls_ssl_init(ssl) ((void)(ssl))
#define mbedtls_ssl_free(ssl) ((void)(ssl))
#define mbedtls_ssl_setup(ssl, config) ((void)(ssl), (void)(config), 0)
#define mbedtls_ssl_set_hostname(ssl, name) ((void)(ssl), (void)(name), 0)
#define mbedtls_ssl_close_notify(ssl) ((void)(ssl))
#define mbedtls_ssl_config_init(config) ((void)(config))
#define mbedtls_ssl_config_free(config) ((void)(config))
#define mbedtls_ssl_config_defaults(config, end, transport, preset) ((void)(config), 0)
#define mbedtls_ssl_conf_rng(config, f, ctx) ((void)(config))
#define mbedtls_ssl_conf_authmode(config, mode) ((void)(config), (void)(mode))
#define mbedtls_ssl_conf_ca_chain(config, ca, crl) ((void)(config))
#define mbedtls_ssl_conf_own_cert(config, cert, key) ((void)(config), 0)
#define mbedtls_entropy_init(ctx) ((void)(ctx))
#define mbedtls_entropy_free(ctx) ((void)(ctx))
#define mbedtls_ctr_drbg_init(ctx) ((void)(ctx))
#define mbedtls_ctr_drbg_free(ctx) ((void)(ctx))
#define mbedtls_ctr_drbg_seed(ctx, f, entropy, custom, len) ((void)(ctx), 0)
#define mbedtls_x509_crt_init(cert) ((void)(cert))
#define mbedtls_x509_crt_free(cert) ((void)(cert))
#define mbedtls_x509_crt_parse(cert, buf, len) ((void)(cert), (void)(buf), (void)(len), 0)
#define mbedtls_pk_init(key) ((void)(key))
#define mbedtls_pk_free(key) ((void)(key))
#define mbedtls_pk_parse_key(key, buf, len, password, password_len, f, ctx) ((void)(key), (void)(buf), (void)(len), 0)
