// Host tests of the ESP32's ssl_socket.c in PicoRuby, with our patch
// 0002-ssl-timeout-and-reason on it (rake test:c): how long a call waits, and
// the reason it gives. The socket, the clock and mbedTLS are stand-ins. The
// peer sends one byte at a time, at the times that a test sets, and a
// handshake or a record is complete after a number of bytes: like mbedTLS, one
// call of it reads the socket many times.
#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "mbedtls/ssl.h"
#include "picoruby.h"
#include "socket.h"

static int failures;
static int checks;

#define CHECK(cond)                                                                                                    \
  do {                                                                                                                 \
    checks++;                                                                                                          \
    if (!(cond)) {                                                                                                     \
      failures++;                                                                                                      \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);                                                           \
    }                                                                                                                  \
  } while (0)

#define NEVER -1
#define HANDSHAKE_BYTES 8
#define RECORD_BYTES 4

static int now_ms;
TickType_t xTaskGetTickCount(void) { return now_ms / portTICK_PERIOD_MS; }

// The peer: the time between two of its bytes (NEVER: it says nothing more),
// how many it sends at that pace before it goes silent, and what ends it then.
static struct {
  int every_ms;
  int bytes;
  int then; // 0 for silence, or an error of mbedtls_net_recv
  int next_ms;
} peer;
static int takes_every_ms; // How long it takes to take a byte of ours

static void
peer_sends(int every_ms, int bytes, int then)
{
  peer.every_ms = every_ms;
  peer.bytes = bytes;
  peer.then = then;
  peer.next_ms = now_ms + every_ms;
}

static int recv_timeout_ms, send_timeout_ms; // 0: without a limit, as in lwIP
static bool nonblock;

int
stub_setsockopt(int fd, int level, int option, const void *value, socklen_t len)
{
  (void)fd, (void)level, (void)len;
  const struct timeval *tv = value;
  int ms = tv->tv_sec * 1000 + tv->tv_usec / 1000;
  if (option == SO_RCVTIMEO) recv_timeout_ms = ms;
  if (option == SO_SNDTIMEO) send_timeout_ms = ms;
  return 0;
}

int
stub_fcntl(int fd, int command, int flags)
{
  (void)fd;
  if (command == F_SETFL) nonblock = flags & O_NONBLOCK;
  return nonblock ? O_NONBLOCK : 0;
}

// Waits until at_ms, or for timeout_ms. A wait without an end fails the test.
static bool
wait_until(int at_ms, int timeout_ms)
{
  if (at_ms != NEVER && at_ms <= now_ms) return true;
  if (nonblock) return false;
  if (timeout_ms == 0 && at_ms == NEVER) {
    printf("FAIL waits forever\n");
    exit(1);
  }
  if (timeout_ms == 0 || (at_ms != NEVER && at_ms <= now_ms + timeout_ms)) {
    now_ms = at_ms;
    return true;
  }
  now_ms += timeout_ms;
  return false;
}

static int connect_result;
int
mbedtls_net_connect(mbedtls_net_context *ctx, const char *host, const char *port, int proto)
{
  (void)host, (void)port, (void)proto;
  if (connect_result == 0) ctx->fd = 3;
  return connect_result;
}

int
mbedtls_net_recv(void *ctx, unsigned char *buf, size_t len)
{
  (void)ctx, (void)len;
  if (peer.bytes == 0 && peer.then) return peer.then;
  if (!wait_until(peer.bytes > 0 ? peer.next_ms : NEVER, recv_timeout_ms)) return MBEDTLS_ERR_SSL_WANT_READ;
  peer.bytes--;
  peer.next_ms = now_ms + peer.every_ms;
  buf[0] = 'a';
  return 1;
}

int
mbedtls_net_send(void *ctx, const unsigned char *buf, size_t len)
{
  (void)ctx, (void)buf, (void)len;
  int at_ms = takes_every_ms == NEVER ? NEVER : now_ms + takes_every_ms;
  return wait_until(at_ms, send_timeout_ms) ? 1 : MBEDTLS_ERR_SSL_WANT_WRITE;
}

void
mbedtls_ssl_set_bio(mbedtls_ssl_context *ssl, void *bio, mbedtls_ssl_send_t *send, mbedtls_ssl_recv_t *recv,
                    void *recv_timeout)
{
  (void)recv_timeout;
  ssl->bio = bio;
  ssl->send = send;
  ssl->recv = recv;
}

static int
read_bytes(mbedtls_ssl_context *ssl, int bytes)
{
  unsigned char c;
  while (ssl->got < bytes) {
    int ret = ssl->recv(ssl->bio, &c, 1);
    if (ret <= 0) return ret;
    ssl->got += ret;
  }
  ssl->got = 0;
  return bytes;
}

int
mbedtls_ssl_handshake(mbedtls_ssl_context *ssl)
{
  int ret = read_bytes(ssl, HANDSHAKE_BYTES);
  return ret > 0 ? 0 : ret;
}

int
mbedtls_ssl_read(mbedtls_ssl_context *ssl, unsigned char *buf, size_t len)
{
  (void)len;
  int ret = read_bytes(ssl, RECORD_BYTES);
  if (ret > 0) memset(buf, 'a', ret);
  return ret;
}

int
mbedtls_ssl_write(mbedtls_ssl_context *ssl, const unsigned char *buf, size_t len)
{
  while (ssl->sent < RECORD_BYTES) {
    int ret = ssl->send(ssl->bio, buf, 1);
    if (ret <= 0) return ret;
    ssl->sent += ret;
  }
  ssl->sent = 0;
  return len;
}

void
mbedtls_strerror(int ret, char *buf, size_t len)
{
  snprintf(buf, len, "%s", ret == MBEDTLS_ERR_SSL_TIMEOUT ? "SSL - The operation timed out" : "UNKNOWN");
}

// In ports/esp32's tcp_socket.c.
bool
Socket_ready(picorb_state *vm, picorb_socket_t *sock)
{
  (void)vm, (void)sock;
  return true;
}

static picorb_ssl_context_t *context;

static picorb_ssl_socket_t *
new_socket(void)
{
  now_ms = 0;
  recv_timeout_ms = send_timeout_ms = connect_result = takes_every_ms = 0;
  nonblock = false;
  picorb_ssl_socket_t *sock = SSLSocket_create(NULL, context);
  SSLSocket_set_hostname(NULL, sock, "nui.test");
  SSLSocket_set_port(NULL, sock, 443);
  return sock;
}

static picorb_ssl_socket_t *
connected_socket(void)
{
  picorb_ssl_socket_t *sock = new_socket();
  peer_sends(10, HANDSHAKE_BYTES, 0);
  CHECK(SSLSocket_connect(NULL, sock));
  return sock;
}

static bool
about(int ms, int expected)
{
  return ms >= expected - 20 && ms <= expected + 20;
}

static void
test_handshake(void)
{
  // Slow, but within the limit.
  picorb_ssl_socket_t *sock = new_socket();
  peer_sends(1000, HANDSHAKE_BYTES, 0);
  CHECK(SSLSocket_connect(NULL, sock));
  CHECK(now_ms == 8000);
  SSLSocket_close(NULL, sock);

  // Says nothing.
  sock = new_socket();
  peer_sends(10, 0, 0);
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(about(now_ms, 10000));
  CHECK(strcmp(SSLSocket_error_message(sock), "handshake: SSL - The operation timed out (-0x6800)") == 0);
  SSLSocket_close(NULL, sock);

  // Begins to answer, then goes silent: no 10s more from the last byte.
  sock = new_socket();
  peer_sends(3000, 3, 0);
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(about(now_ms, 10000));
  SSLSocket_close(NULL, sock);

  // Goes on answering, each time well within 10s.
  sock = new_socket();
  peer_sends(4000, HANDSHAKE_BYTES, 0);
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(about(now_ms, 10000));
  SSLSocket_close(NULL, sock);
}

static void
test_reasons(void)
{
  // TLS.open (app/lib/nui/tls.rb) looks for these words.
  picorb_ssl_socket_t *sock = new_socket();
  peer_sends(10, 0, MBEDTLS_ERR_NET_CONN_RESET);
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(strcmp(SSLSocket_error_message(sock), "handshake: reset by the peer (-0x0050)") == 0);
  SSLSocket_close(NULL, sock);

  sock = new_socket();
  connect_result = MBEDTLS_ERR_NET_UNKNOWN_HOST;
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(strcmp(SSLSocket_error_message(sock), "connect: unknown host (-0x0052)") == 0);
  SSLSocket_close(NULL, sock);
}

static void
test_read(void)
{
  char buf[16];
  picorb_ssl_socket_t *sock = connected_socket();

  // Part of a record, then silence. The limit is on the whole read, and the
  // rest of the record is read by the next one.
  int started = now_ms;
  peer_sends(25000, 2, 0);
  CHECK(SSLSocket_recv(NULL, sock, buf, sizeof(buf), false) == PICORB_RECV_TIMEOUT);
  CHECK(about(now_ms - started, 60000));
  peer_sends(10, 2, 0);
  CHECK(SSLSocket_recv(NULL, sock, buf, sizeof(buf), false) == RECORD_BYTES);

  // Does not wait, also after a read that did.
  started = now_ms;
  peer_sends(10, 0, 0);
  CHECK(SSLSocket_recv(NULL, sock, buf, sizeof(buf), true) == PICORB_RECV_WOULD_BLOCK);
  CHECK(now_ms == started);
  peer_sends(0, RECORD_BYTES, 0);
  CHECK(SSLSocket_recv(NULL, sock, buf, sizeof(buf), true) == RECORD_BYTES);
  SSLSocket_close(NULL, sock);
}

static void
test_write(void)
{
  picorb_ssl_socket_t *sock = connected_socket();
  int started = now_ms;
  takes_every_ms = 2000;
  CHECK(SSLSocket_send(NULL, sock, "hello", 5) == 5);
  CHECK(now_ms - started == 8000);

  // The time of the write before does not count.
  started = now_ms;
  takes_every_ms = 4000;
  CHECK(SSLSocket_send(NULL, sock, "hello", 5) == -1);
  CHECK(about(now_ms - started, 10000));
  CHECK(strcmp(SSLSocket_error_message(sock), "write: SSL - The operation timed out (-0x6800)") == 0);
  CHECK(SSLSocket_closed(NULL, sock));
  SSLSocket_close(NULL, sock);
}

int
main(void)
{
  context = SSLContext_create(NULL);
  test_handshake();
  test_reasons();
  test_read();
  test_write();
  SSLContext_free(NULL, context);
  printf("ssl_socket_test: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
