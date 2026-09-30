# Prints which button is pressed, to find the pins. Usage: load "/home/nui/buttons.mrb"
require "gpio"
pins = { 0 => GPIO.new(0, GPIO::IN | GPIO::PULL_UP), 42 => GPIO.new(42, GPIO::IN | GPIO::PULL_UP) }
last = nil
puts "buttons: watching G0 and G42 for 60 seconds"
3000.times do
  state = pins.map { |pin, gpio| gpio.low? ? "G#{pin}:pressed" : "G#{pin}:released" }.join(" ")
  if state != last
    puts "buttons: #{state}"
    last = state
  end
  sleep_ms 20
end
puts "buttons: done"
