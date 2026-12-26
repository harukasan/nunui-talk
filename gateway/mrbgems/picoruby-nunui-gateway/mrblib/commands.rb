# What nunui-gateway on the computer can ask the AtomS3U.
class GatewayCommands
  def initialize
    @restart = nil
  end

  # Sent once at the start, for a computer that is already listening.
  def ready
    message = status
    message["event"] = "ready"
    message
  end

  # The answer to request, with its number in "re".
  def answer(request)
    reply = run(request)
    reply["re"] = request["id"]
    reply
  rescue StandardError => e
    { "re" => request["id"], "ok" => false, "error" => "#{e.message} (#{e.class})" }
  end

  # Restarts if the last request asked for it. Apart from answer, so that the
  # answer goes out first.
  def run_restart
    if @restart == "restart"
      Gateway.restart
    elsif @restart == "bootloader"
      Gateway.bootloader
    end
  end

  private

  def run(request)
    command = request["cmd"]
    if command == "hello"
      status
    elsif command == "restart" || command == "bootloader"
      @restart = command
      { "ok" => true }
    else
      { "ok" => false, "error" => "unknown command" }
    end
  end

  def status
    status = Gateway.status
    status["ruby_free_heap"] = PicoRubyVM.memory_statistics[:free]
    status["ok"] = true
    status
  end
end
