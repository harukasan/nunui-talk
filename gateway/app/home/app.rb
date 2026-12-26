# The AtomS3U's app: R2P2 runs it at boot, before its shell. Ctrl-C ends it and
# leaves the shell, where `load "/home/app.mrb"` in irb starts it again. The
# relay itself is in C, and goes on without the app. The classes are in
# mrbgems/picoruby-nunui-gateway/mrblib/.
require "json"
require "base64"

console = GatewayConsole.new(STDIN)
commands = GatewayCommands.new(GatewaySettings.new)

commands.start
console.send(commands.ready)
puts "Ctrl-C for the shell"

until console.interrupted?
  while (request = console.next_request)
    console.send(commands.answer(request))
    commands.run_restart
  end
  while (event = commands.next_event)
    console.send(event)
  end
  sleep_ms 10
end
