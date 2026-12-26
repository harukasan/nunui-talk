# The AtomS3U's app: R2P2 runs it at boot, before its shell. Ctrl-C ends it and
# leaves the shell, where `load "/home/app.mrb"` in irb starts it again. The
# relay itself is in C, and goes on without the app. The classes are in
# mrbgems/picoruby-nunui-gateway/mrblib/.
require "json"
require "base64"

console = GatewayConsole.new(STDIN)
settings = GatewaySettings.new
commands = GatewayCommands.new(settings)
light = GatewayLight.new
lit_at = nil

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
  now = Machine.board_millis
  if lit_at.nil? || now - lit_at >= GatewayLight::UPDATE_MS
    lit_at = now
    light.show(GatewayLight.state_of(Gateway.status, settings.key))
  end
  sleep_ms 10
end
# The relay goes on, but nothing would keep the color up to date.
light.show("off")
