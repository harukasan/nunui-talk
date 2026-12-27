#pragma once
#include <netdb.h>
#include <netinet/in.h>
int stub_getaddrinfo(const char *host, const char *port, const struct addrinfo *hints, struct addrinfo **list);
#define getaddrinfo stub_getaddrinfo
#define freeaddrinfo(list) ((void)(list))
