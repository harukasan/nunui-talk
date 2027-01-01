# Pins of the nunui main board (M5Stamp-S3Bat carrier).
# See docs/hardware/nunui-board.md for the whole pin map.
module Board
  MIC_CLK = 7
  MIC_DATA = 6
  # Speech at a normal distance is quiet, and the live transcription mishears it.
  # Four times was right every time with a recorded "81 times 9" (2026-10-25).
  MIC_GAIN = 4
  # 30s at 16kHz (960KB of the 8MB PSRAM). It is read out while it records, so a
  # recording can be longer.
  # Recording starts at the tap, but connecting to the server takes 1.4s, and
  # more after a while (see README), and the speech has to wait here until
  # then, or while the Wi-Fi stalls.
  MIC_BUFFER_BYTES = 16000 * 2 * 30

  # ATMC071 speech synthesizer, 19200bps. The nets ATMC_RX (G9) and ATMC_TX (G8)
  # are named after the ATMC071's side, so the ESP32 sends on G9.
  VOICE_TX = 9
  VOICE_RX = 8
  # 0 to 9, which Voice caps at 8 for the speaker. Checked by ear up to 8 on
  # 2026-10-25, and the top since the nui wears a hat over it. The setting is
  # lost at power off.
  VOICE_VOLUME = 8

  # MMA8451Q accelerometer at 0x1D
  IMU_SDA = 11
  IMU_SCL = 10
  IMU_INT1 = 3
  # Taps on the head. Measure in the plush and adjust.
  TAP_THRESHOLD_MG = 1000
  TAP_THRESHOLD_SPEAKING_MG = 2000
  # A fall: every axis within this for this long, which is a drop of 7cm
  # (AN4070: under 350mg, 120ms or more). The sensor counts in 63mg steps.
  FALL_THRESHOLD_MG = 315
  FALL_MS = 120
  # For each axis of the body (x right, y up, z front), the sensor's axis
  # (0 to 2) and its sign. Measured in all six ways up on 2026-12-22 with
  # app/home/bringup/orientation.rb.
  IMU_AXES = [[0, 1], [1, -1], [2, 1]]

  # M5PM1 power management at 0x6E, on the module's internal bus
  PM1_SDA = 48
  PM1_SCL = 47

  # LINE_R through the SN74LVC4245A. OE# is active low.
  EQUIP_DATA = 4
  EQUIP_OE_N = 5

  # The lightstick on the hand (LINE_R). With the pull-up, G2 reads 0.6 to 0.7V with
  # a lightstick and 3.2V (the ADC's top) without one (measured 2026-10-30).
  LIGHTSTICK_LOOK_MS = 50
  LIGHTSTICK_DETECT_MV = 1500
  LIGHTSTICK_DETECT_COUNT = 3
  # While it is lit, LINE_R is cut for a moment every so often. G2 reads 2.4V
  # from 2 to 50ms after with a lightstick and 2.9 to 3.2V without one. The cut
  # is short, so that the 100uF keeps the LED lit through it (500ms let it go
  # dark, and 20ms let it blink: 5.8mA for 20ms drops 100uF by 1.2V).
  LIGHTSTICK_CHECK_MS = 10_000
  LIGHTSTICK_OFF_MS = 5
  LIGHTSTICK_ATTACHED_MV = 2650
  # Dark for this long, its power is cut until the next color. A shorter dark,
  # as in blinking, keeps the power.
  LIGHTSTICK_DARK_MS = 1000
  # After that cut, G2 is left alone this long while the 100uF runs down, so
  # that the LED does not take the pull-up of a read for data. With a
  # lightstick, G2 reads 2.1V right after, 1.9V at 1s and 1.3V at 5s, and 2.9V
  # once it is taken off (measured 2026-12-29).
  LIGHTSTICK_DRAIN_MS = 1000
  LIGHTSTICK_SHORT_RETRY_MS = 10_000
  # 0 to 255, the cap for all colors alike. Only app/home/bringup uses it now:
  # Lightstick caps each color by LIGHTSTICK_LEVELS instead.
  LIGHTSTICK_MAX_BRIGHTNESS = 77
  # The SK6812SIDE-A draws much at full. The full R, G and B at each level, 0
  # (off) to 7, balanced for white, and the current of full white at each:
  # 0, 0.3, 1.3, 3.1, 5.8, 9.6, 14 and 20mA.
  LIGHTSTICK_LEVELS = [
    [0, 0, 0],
    [2, 3, 1],
    [10, 12, 5],
    [24, 30, 12],
    [45, 56, 23],
    [74, 92, 37],
    [110, 137, 55],
    [155, 193, 77],
  ]
  # The level from start, 0 to 7.
  LIGHTSTICK_LEVEL = 4

  # Palm contacts, named after the nets. Only TOUCH_R (G2, the hand on LINE_R
  # with the lightstick) is wired. TOUCH_L (G1) goes nowhere.
  PAD_LEFT = 1
  PAD_RIGHT = 2
  # The touch value of G2 is about 123000 without a hand and 170000 to 185000
  # with one (measured 2026-10-30). Touched is this many percent above the
  # value without a hand, and let go below TOUCH_RELEASE_PERCENT.
  TOUCH_RISE_PERCENT = 20
  TOUCH_RELEASE_PERCENT = 10
  TOUCH_SETTLE_MS = 300
  # A touch lasts this long. A lightstick put on the hand raises the value for
  # the 100 to 150ms until Lightstick finds it.
  TOUCH_HOLD_MS = 250
  # A touch this long is taken for a wrong baseline, and the pad starts over.
  TOUCH_STUCK_MS = 30_000
end
