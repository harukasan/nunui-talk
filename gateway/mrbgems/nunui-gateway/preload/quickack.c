// Loaded into passt with LD_PRELOAD (see Sys.spawn). Some servers now and then
// reset a TLS connection whose ACK of the TCP handshake comes alone and the
// ClientHello a little later, as it does when it has to come from the nui by
// radio. With TCP_QUICKACK off before the connect, Linux keeps that ACK back for
// up to 200 ms and sends it together with the ClientHello.
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

// Only for TLS, where the client speaks first. Where the server does, as in SSH,
// it would only start 200 ms later.
#ifndef QUICKACK_PORT
#define QUICKACK_PORT 443
#endif

int
connect(int fd, const struct sockaddr *address, socklen_t length)
{
  // The port is at the same place for IPv4 and IPv6.
  if (length >= sizeof(struct sockaddr_in) &&
      (address->sa_family == AF_INET || address->sa_family == AF_INET6) &&
      ((const struct sockaddr_in *)address)->sin_port == htons(QUICKACK_PORT)) {
    int error = errno;
    int off = 0;
    setsockopt(fd, IPPROTO_TCP, TCP_QUICKACK, &off, sizeof(off)); // fails for UDP, which is fine
    errno = error;
  }
  return (int)syscall(SYS_connect, fd, address, length);
}
