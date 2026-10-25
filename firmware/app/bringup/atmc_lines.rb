# Looks at the idle level of the two UART lines to the ATMC071 with a pull-down.
# A line the ATMC071 drives (its TXD, idle High) stays High.
# Usage (on the device, in irb): load "/home/bringup/atmc_lines.mrb"
require "gpio"

# G12 and G13 are not wired on the nunui board, for comparison.
[8, 9, 12, 13].each do |pin|
  down = GPIO.new(pin, GPIO::IN | GPIO::PULL_DOWN).read
  up = GPIO.new(pin, GPIO::IN | GPIO::PULL_UP).read
  puts "atmc_lines: G#{pin} pull-down=#{down} pull-up=#{up}"
end
