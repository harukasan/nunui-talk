# The AtomS3U's app: R2P2 runs it at boot, before its shell. Ctrl-C ends it and
# leaves the shell, where `load "/home/app.mrb"` in irb starts it again. Its
# classes are in mrbgems/picoruby-nunui-gateway/mrblib/.
require "json"

console = GatewayConsole.new(STDIN)
commands = GatewayCommands.new

console.send(commands.ready)
puts "Ctrl-C for the shell"

until console.interrupted?
  while (request = console.next_request)
    console.send(commands.answer(request))
    commands.run_restart
  end
  sleep_ms 10
end
