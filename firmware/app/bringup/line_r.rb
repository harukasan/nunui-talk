# Reads the palm pads (G1, G2) with the internal pulls, and drives LINE_R through
# the SN74LVC4245A to see that it follows G4. LINE_R reaches G2 through R5 4.7k and
# the BAT54S clamp, so G2 reads about 0V when LINE_R is Low and about 3.3V when it
# is 5V. The SN74LVC4245A is Hi-Z while its 5V side is off, so this also shows that
# 5V_OUT is on.
# Usage (on the device, in irb): load "/home/bringup/line_r.mrb"
require "gpio"
require "adc"
load "/home/nui/board.mrb"

data = GPIO.new(Board::EQUIP_DATA, GPIO::OUT)
oe_n = GPIO.new(Board::EQUIP_OE_N, GPIO::OUT)
data.write(0)
oe_n.write(1)

def pad_mv(adc)
  sum = 0
  8.times { sum += adc.read_raw }
  sum * 3300 / 8 / 4095
end

adcs = {}
[Board::PAD_LEFT, Board::PAD_RIGHT].each do |pin|
  adcs[pin] = adc = ADC.new(pin)
  GPIO.pull_up_at(pin)
  sleep_ms(1)
  up = pad_mv(adc)
  GPIO.pull_down_at(pin)
  sleep_ms(1)
  down = pad_mv(adc)
  puts "line_r: G#{pin} pull-up=#{up}mV pull-down=#{down}mV"
end

right = adcs[Board::PAD_RIGHT]
GPIO.pull_up_at(Board::PAD_RIGHT)
sleep_ms(1)
if pad_mv(right) < 200
  puts "line_r: G2 is low with OE# high, LINE_R may be shorted. Not driving it"
else
  oe_n.write(0) # G4 is Low, so LINE_R goes Low first
  sleep_ms(1)
  puts "line_r: OE#=L G4=L, G2 with pull-up=#{pad_mv(right)}mV (expect about 0)"
  GPIO.pull_down_at(Board::PAD_RIGHT)
  data.write(1)
  sleep_ms(5)
  high = pad_mv(right)
  data.write(0)
  sleep_ms(1)
  low = pad_mv(right)
  oe_n.write(1)
  puts "line_r: OE#=L G4=H, G2 with pull-down=#{high}mV (expect about 3300)"
  puts "line_r: OE#=L G4=L, G2 with pull-down=#{low}mV"
  sleep_ms(1)
  puts "line_r: OE#=H, G2 with pull-down=#{pad_mv(right)}mV (expect about 0)"
end
