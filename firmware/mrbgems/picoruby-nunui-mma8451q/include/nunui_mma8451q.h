#ifndef NUNUI_MMA8451Q_DEFINED_H_
#define NUNUI_MMA8451Q_DEFINED_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Reads the acceleration at +-2g into xyz, in mg. Returns 0 on success, or a
// negative value if the sensor did not answer, with xyz as it was.
int MMA8451Q_read_mg(int unit_num, uint32_t timeout_us, int32_t xyz[3]);

#ifdef __cplusplus
}
#endif

#endif /* NUNUI_MMA8451Q_DEFINED_H_ */
