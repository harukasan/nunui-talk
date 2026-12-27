// Host tests of the ESP32's ssl_socket.c in PicoRuby, with our patch
// 0002-ssl-timeout-and-reason on it (rake test:c): how long a call waits, the
// reason it gives, and when the ClientHello goes out. The socket, the clock,
// lwIP and mbedTLS are stand-ins. The peer sends one byte at a time, at the
// times that a test sets, and a handshake or a record is complete after a
// number of bytes: like mbedTLS, one call of it reads the socket many times.
#include <errno.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/netdb.h"
#include "lwip/priv/sockets_priv.h"
#include "lwip/sockets.h"
#include "lwip/tcp.h"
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

// The connection: lwIP takes the ClientHello while the SYN is out, and sends it
// with its ACK of the SYN,ACK.
#define HELLO "ClientHello"
static struct {
  bool unknown_host;
  int refused;      // How many of the host's two addresses refuse
  bool no_memory;   // lwIP has none for the ClientHello
  bool fast_answer; // The SYN,ACK is here before the ClientHello is queued
  int open;         // Sockets that are not closed
  int hellos;       // ClientHellos that went out whole
  bool with_ack;    // The last of them did so with the ACK
} net;
static struct tcp_pcb pcb;
static struct netconn conn = {.pcb.tcp = &pcb};
static struct lwip_sock lwip_sock = {.conn = &conn};
static bool hello_queued;

int
stub_getaddrinfo(const char *host, const char *port, const struct addrinfo *hints, struct addrinfo **list)
{
  static struct addrinfo second, first = {.ai_next = &second};
  (void)host, (void)port, (void)hints;
  *list = &first;
  return net.unknown_host ? EAI_NONAME : 0;
}

int
stub_socket(int family, int type, int protocol)
{
  (void)family, (void)type, (void)protocol;
  net.open++;
  nonblock = false;
  return 3;
}

int
stub_close(int fd)
{
  (void)fd;
  net.open--;
  return 0;
}

int
stub_connect(int fd, const struct sockaddr *addr, socklen_t len)
{
  (void)fd, (void)addr, (void)len;
  CHECK(nonblock);
  pcb.state = net.fast_answer ? ESTABLISHED : SYN_SENT;
  hello_queued = false;
  errno = EINPROGRESS;
  return -1;
}

struct lwip_sock *
lwip_socket_dbg_get_socket(int fd)
{
  (void)fd;
  return &lwip_sock;
}

err_t
tcp_write(struct tcp_pcb *to, const void *data, uint16_t len, uint8_t flags)
{
  CHECK(to == &pcb && flags == TCP_WRITE_FLAG_COPY);
  CHECK(len == strlen(HELLO) && memcmp(data, HELLO, len) == 0);
  if (net.no_memory) return ERR_MEM;
  hello_queued = true;
  return ERR_OK;
}

err_t
tcp_output(struct tcp_pcb *to)
{
  CHECK(to->state == ESTABLISHED); // Before that it would send the data without an ACK
  if (hello_queued) net.hellos++;
  hello_queued = false;
  return ERR_OK;
}

int
stub_select(int count, fd_set *readable, fd_set *writable, fd_set *failed, struct timeval *timeout)
{
  (void)count, (void)readable, (void)writable, (void)failed, (void)timeout;
  if (net.refused == 0 && pcb.state == SYN_SENT) {
    pcb.state = ESTABLISHED;
    net.with_ack = hello_queued;
    if (hello_queued) net.hellos++;
    hello_queued = false;
  }
  return 1;
}

int
stub_getsockopt(int fd, int level, int option, void *value, socklen_t *len)
{
  (void)fd, (void)level, (void)len;
  CHECK(option == SO_ERROR);
  *(int *)value = net.refused > 0 ? ECONNREFUSED : 0;
  if (net.refused > 0) net.refused--;
  return 0;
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
  (void)ctx, (void)len;
  int at_ms = takes_every_ms == NEVER ? NEVER : now_ms + takes_every_ms;
  if (!wait_until(at_ms, send_timeout_ms)) return MBEDTLS_ERR_SSL_WANT_WRITE;
  if (buf[0] == 'o' && len == 1) net.hellos++; // The end of the ClientHello
  return 1;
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
  if (!ssl->hello) {
    int ret = ssl->send(ssl->bio, (const unsigned char *)HELLO, strlen(HELLO));
    if (ret != (int)strlen(HELLO)) return ret < 0 ? ret : MBEDTLS_ERR_SSL_INTERNAL_ERROR;
    ssl->hello = true;
  }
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
  recv_timeout_ms = send_timeout_ms = takes_every_ms = 0;
  nonblock = false;
  memset(&net, 0, sizeof(net));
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
  net.unknown_host = true;
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(strcmp(SSLSocket_error_message(sock), "connect: unknown host (-0x0052)") == 0);
  SSLSocket_close(NULL, sock);
}

static void
test_client_hello(void)
{
  // With the ACK, once, and the socket blocks again.
  picorb_ssl_socket_t *sock = connected_socket();
  CHECK(net.hellos == 1 && net.with_ack);
  CHECK(!nonblock);
  SSLSocket_close(NULL, sock);

  // The SYN,ACK was faster: at once.
  sock = new_socket();
  net.fast_answer = true;
  peer_sends(10, HANDSHAKE_BYTES, 0);
  CHECK(SSLSocket_connect(NULL, sock));
  CHECK(net.hellos == 1 && now_ms == HANDSHAKE_BYTES * 10);
  SSLSocket_close(NULL, sock);

  // lwIP did not take it: through the socket, within the limit of the handshake.
  sock = new_socket();
  net.no_memory = true;
  peer_sends(10, HANDSHAKE_BYTES, 0);
  CHECK(SSLSocket_connect(NULL, sock));
  CHECK(net.hellos == 1 && !net.with_ack);
  SSLSocket_close(NULL, sock);

  sock = new_socket();
  net.no_memory = true;
  takes_every_ms = NEVER;
  peer_sends(10, HANDSHAKE_BYTES, 0);
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(about(now_ms, 10000));
  CHECK(strcmp(SSLSocket_error_message(sock), "handshake: SSL - The operation timed out (-0x6800)") == 0);
  SSLSocket_close(NULL, sock);

  // The first address refuses: the same ClientHello goes to the second.
  sock = new_socket();
  net.refused = 1;
  peer_sends(10, HANDSHAKE_BYTES, 0);
  CHECK(SSLSocket_connect(NULL, sock));
  CHECK(net.hellos == 1 && net.with_ack && net.open == 1);
  SSLSocket_close(NULL, sock);

  // Both do.
  sock = new_socket();
  net.refused = 2;
  CHECK(!SSLSocket_connect(NULL, sock));
  CHECK(net.hellos == 0 && net.open == 0);
  CHECK(strcmp(SSLSocket_error_message(sock), "connect: cannot connect (-0x0044)") == 0);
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
  test_client_hello();
  test_read();
  test_write();
  SSLContext_free(NULL, context);
  printf("ssl_socket_test: %d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
