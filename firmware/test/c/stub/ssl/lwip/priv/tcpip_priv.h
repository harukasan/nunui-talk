#pragma once
#include "../tcp.h"
struct tcpip_api_call_data { int unused; };
typedef err_t (*tcpip_api_call_fn)(struct tcpip_api_call_data *call);
#define tcpip_api_call(fn, call) ((fn)(call))
