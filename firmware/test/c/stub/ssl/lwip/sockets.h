#pragma once
#include <fcntl.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
// The test keeps the timeouts and plays the connection, and needs no real socket.
int stub_setsockopt(int fd, int level, int option, const void *value, socklen_t len);
#define setsockopt stub_setsockopt
int stub_getsockopt(int fd, int level, int option, void *value, socklen_t *len);
#define getsockopt stub_getsockopt
int stub_fcntl(int fd, int command, int flags);
#define fcntl stub_fcntl
int stub_socket(int family, int type, int protocol);
#define socket(family, type, protocol) stub_socket(family, type, protocol)
int stub_connect(int fd, const struct sockaddr *addr, socklen_t len);
#define connect stub_connect
int stub_select(int count, fd_set *readable, fd_set *writable, fd_set *failed, struct timeval *timeout);
#define select stub_select
int stub_close(int fd);
#define close stub_close
