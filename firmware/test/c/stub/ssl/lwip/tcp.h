#pragma once
#include <stddef.h>
#include <stdint.h>
typedef int8_t err_t;
#define ERR_OK 0
#define ERR_MEM -1
#define ERR_CONN -11
#define TCP_WRITE_FLAG_COPY 1
enum tcp_state { SYN_SENT = 2, ESTABLISHED = 4 };
struct tcp_pcb { enum tcp_state state; };
err_t tcp_write(struct tcp_pcb *pcb, const void *data, uint16_t len, uint8_t flags);
err_t tcp_output(struct tcp_pcb *pcb);
