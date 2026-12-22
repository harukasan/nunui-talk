// For the host test: the I2C units' signals in the GPIO matrix.
#pragma once
typedef struct {
  int sda_out_sig, sda_in_sig, scl_out_sig, scl_in_sig;
} i2c_signal_conn_t;
static const i2c_signal_conn_t i2c_periph_signal[2] = { { 0, 0, 0, 0 }, { 0, 0, 0, 0 } };
