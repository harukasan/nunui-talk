#pragma once
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/time.h>
// The test keeps the timeouts, and needs no real socket.
int stub_setsockopt(int fd, int level, int option, const void *value, socklen_t len);
#define setsockopt stub_setsockopt
int stub_fcntl(int fd, int command, int flags);
#define fcntl stub_fcntl
