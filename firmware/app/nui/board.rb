# Pins of the nunui main board (M5Stamp-S3Bat carrier).
# See docs/hardware/nunui-board.md for the whole pin map.
module Board
  MIC_CLK = 7
  MIC_DATA = 6
  # Speech at a normal distance is quiet, and the live transcription mishears it.
  # Four times was right every time with a recorded "81 times 9" (2026-10-25).
  MIC_GAIN = 4

  # ATMC071 speech synthesizer, 19200bps. The nets ATMC_RX (G9) and ATMC_TX (G8)
  # are named after the ATMC071's side, so the ESP32 sends on G9.
  VOICE_TX = 9
  VOICE_RX = 8
  # 0 to 9. Checked by ear up to 7 on 2026-10-25. The setting is lost at power off.
  VOICE_VOLUME = 7

  # MMA8451Q accelerometer at 0x1D
  IMU_SDA = 11
  IMU_SCL = 10
  IMU_INT1 = 3
  # Taps on the head. Measure in the plush and adjust.
  TAP_THRESHOLD_MG = 1000
  TAP_THRESHOLD_SPEAKING_MG = 2000

  # M5PM1 power management at 0x6E, on the module's internal bus
  PM1_SDA = 48
  PM1_SCL = 47

  # LINE_R through the SN74LVC4245A. OE# is active low.
  EQUIP_DATA = 4
  EQUIP_OE_N = 5

  # Palm contacts
  PAD_LEFT = 1
  PAD_RIGHT = 2
end
