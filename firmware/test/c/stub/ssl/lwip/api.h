#pragma once
#include "tcp.h"
struct netconn { union { struct tcp_pcb *tcp; } pcb; };
