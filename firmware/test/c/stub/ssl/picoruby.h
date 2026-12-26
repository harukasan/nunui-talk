#pragma once
#include <stdlib.h>
#include <string.h>
#define picorb_alloc(vm, size) ((void)(vm), malloc(size))
#define picorb_free(vm, p) ((void)(vm), free(p))
#define SSL_VERIFY_NONE 0
#define SSL_VERIFY_PEER 1
