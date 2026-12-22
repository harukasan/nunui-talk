# Runs SelfTest (nui/self_test.rb) from the shell, with its own microphone and
# accelerometer. While the nui runs, type "selftest" on the serial console
# instead (tools/selftest.sh).
# Usage (on the device, in irb): load "/home/selftest.mrb"
require "machine"
require "json"
require "network"
require "nui/board"
require "nui/voice"
require "nui/tls"
require "nui/imu"
require "nui/self_test"

config = begin
  File.exist?("/etc/nui.json") ? JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read }) : {}
rescue => e
  puts "selftest: cannot read /etc/nui.json: #{e.message}"
  {}
end
Voice.mute = true if config["mute"]
Voice.reset
SelfTest.new(config).run
