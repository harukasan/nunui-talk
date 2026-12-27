#pragma once
#define _DEFAULT_SOURCE // getaddrinfo with -std=c11
// Included before all else (cc -include): PicoRuby's socket.h takes the host
// for its POSIX port by these macros. The system's headers, which may look at
// them too, go first.
#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/types.h>
#undef __linux__
#undef __APPLE__
#undef __unix__
#define PICORB_PLATFORM_ESP32
#define PICORB_VM_MRUBY
