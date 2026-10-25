# Checks the ATMC071 speech synthesizer on J1.
# Usage (on the device, in irb):
#   load "/home/bringup/atmc.mrb"
require "uart"
load "/home/nui/board.mrb"

def atmc_uart
  $atmc ||= UART.new(unit: :ESP32_UART1, txd_pin: Board::VOICE_TX, rxd_pin: Board::VOICE_RX, baudrate: 19200)
end

# Collects what the ATMC071 sends back until ">" or the timeout.
def atmc_receive(ms)
  uart = atmc_uart
  received = ""
  started = Machine.board_millis
  while Machine.board_millis - started < ms
    n = uart.bytes_available
    if n > 0
      received << uart.read(n)
      break if received.end_with?(">")
    else
      sleep_ms(5)
    end
  end
  [received, Machine.board_millis - started]
end

def atmc_send(line, ms = 5000)
  atmc_receive(0)
  atmc_uart.write(line + "\n")
  received, elapsed = atmc_receive(ms)
  puts "atmc: #{line.inspect} -> #{received.inspect} in #{elapsed}ms"
  received
end

puts "atmc: before #{atmc_receive(300)[0].inspect}"
# It goes to standby after every command and wakes up on the next byte. If that
# byte were lost, "#V" would come back as an error instead of the version.
atmc_send("#V")
atmc_send("#G5")
atmc_send("#S5")
atmc_send("こんにちわ。")
atmc_send("ぬいぐるみの、ぬぬいです。")
# A command it does not know should come back as EXXX>.
atmc_send("#Q")
