# Runs the built nunui-gateway against a stand-in for the AtomS3U: two pseudo
# terminals, behind links that can be moved to pull the plug. passt is replaced
# by fake_passt.rb, except in the last test.
require "minitest/autorun"
require "fileutils"
require "io/wait"
require "json"
require "pty"
require "socket"
require "timeout"
require "tmpdir"

class ProgramTest < Minitest::Test
  parallelize_me!

  PROGRAM = File.expand_path("../build/host/bin/nunui-gateway", __dir__)
  START = "\0\0\0\0".b
  HELLO = { "ok" => true, "version" => "1.2", "ssid" => "nunui-gw-0000", "channel" => 6, "relay" => "ready",
            "stations" => ["02:00:00:00:00:01"], "free_heap" => 150_000 }.freeze

  # One of the AtomS3U's serial ports, seen from the AtomS3U.
  class Port
    TIOCNXCL = 0x540D

    def initialize(link)
      @master, slave = PTY.open
      @master.binmode
      path = slave.path
      # Nobody but nunui-gateway may keep the other end open: its closing is what we wait for.
      @slave = slave
      @buffer = "".b
      FileUtils.ln_sf(path, link)
    end

    def write(data)
      @master.write(data)
      @master.flush
    end

    def read(size, seconds = 5)
      fill(seconds) until @buffer.bytesize >= size
      @buffer.slice!(0, size)
    end

    def gets(seconds = 5)
      fill(seconds) until @buffer.include?("\n")
      @buffer.slice!(0, @buffer.index("\n") + 1)
    end

    def quiet?(seconds)
      @buffer.empty? && !@master.wait_readable(seconds)
    end

    def release = @slave.ioctl(TIOCNXCL)

    def unplug
      @slave.close
      @master.close
    end

    private

    def fill(seconds)
      raise "nothing came" unless @master.wait_readable(seconds)
      @buffer << @master.readpartial(4096)
    end
  end

  def setup
    skip "build it with `rake host` first" unless File.executable?(PROGRAM)
    @dir = Dir.mktmpdir
    @bin = File.join(@dir, "bin")
    Dir.mkdir(@bin)
    FileUtils.ln_s(File.expand_path("fake_passt.rb", __dir__), File.join(@bin, "passt"))
    @passt_log = File.join(@dir, "passt.log")
    @log = File.join(@dir, "log")
    @env = { "XDG_RUNTIME_DIR" => @dir, "XDG_CONFIG_HOME" => @dir, "FAKE_PASST_LOG" => @passt_log,
             "FAKE_VOICE_LOG" => (@voice_log = File.join(@dir, "voice.log")), "NUNUI_GATEWAY_BY_ID" => File.join(@dir, "by-id"), "PATH" => "#{@bin}:#{ENV["PATH"]}" }
    plug
  end

  def teardown
    return unless @dir
    if @pid
      Process.kill(:KILL, @pid)
      Process.wait(@pid)
    end
    FileUtils.rm_rf(@dir)
  end

  def plug
    @console = Port.new(File.join(@dir, "console"))
    @ethernet = Port.new(File.join(@dir, "ethernet"))
  end

  def start(*options)
    @pid = spawn(@env, PROGRAM, "run", "--console", File.join(@dir, "console"),
                 "--ethernet", File.join(@dir, "ethernet"), *options, %i[out err] => [@log, "a"])
  end

  # Lets the commands find the ports by themselves.
  def show_ports
    by_id = @env["NUNUI_GATEWAY_BY_ID"]
    Dir.mkdir(by_id)
    FileUtils.ln_s(File.join(@dir, "console"), File.join(by_id, "usb-nunui_nunui-gateway_X-if00"))
    FileUtils.ln_s(File.join(@dir, "ethernet"), File.join(by_id, "usb-nunui_nunui-gateway_X-if02"))
  end

  # Starts it and answers its hello.
  def start_connected
    start
    answer(HELLO)
    assert_equal START, @ethernet.read(4)
  end

  def answer(reply)
    line = @console.gets
    request = JSON.parse(line.delete_prefix("@gw "))
    @console.write("\x1e@gw #{JSON.generate(reply.merge("re" => request["id"]))}\n")
    request
  end

  # Waits for the program to end by itself or by signal, and returns its exit status.
  def finish(signal = nil, seconds: 10)
    Process.kill(signal, @pid) if signal
    _, status = Timeout.timeout(seconds) { Process.wait2(@pid) }
    @pid = nil
    status.exitstatus
  end

  def log
    File.exist?(@log) ? File.read(@log) : ""
  end

  def wait_for(what, seconds: 5)
    deadline = now + seconds
    until yield
      flunk "#{what} did not happen. The log:\n#{log}" if now > deadline
      sleep 0.02
    end
  end

  def wait_for_log(text, seconds: 5)
    wait_for("\"#{text}\"", seconds: seconds) { log.include?(text) }
  end

  def now
    Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end

  def frame(size, byte = "x")
    [size].pack("N") + (byte * size).b
  end

  # The PIDs of the passts that the program has started and that still run.
  def passts
    File.read("/proc/#{@pid}/task/#{@pid}/children").split.reject do |pid|
      File.read("/proc/#{pid}/stat").include?(") Z ")
    end
  end

  # How often passt has been started. Each writes its line a little after the start.
  def passt_starts
    File.exist?(@passt_log) ? File.readlines(@passt_log).size : 0
  end

  def local
    socket = UNIXSocket.new(File.join(@dir, "nunui-gateway.sock"))
    return socket unless block_given?
    begin
      yield socket
    ensure
      socket.close
    end
  end

  def ask(socket, request)
    socket.puts(JSON.generate(request))
    JSON.parse(Timeout.timeout(5) { socket.gets })
  end

  def run_command(*argv)
    out = IO.popen(@env, [PROGRAM, *argv, { err: %i[child out] }], &:read)
    [out, $?.exitstatus]
  end

  def test_frames_go_both_ways
    start_connected
    frames = [frame(14, "a"), frame(1514, "b"), frame(60, "c")]
    # In pieces that do not fit the frames.
    frames.join.scan(/.{1,700}/m) { |piece| @ethernet.write(piece) }
    assert_equal frames.join, @ethernet.read(frames.join.size)
    arguments = File.read(@passt_log)
    assert_match(/--address 10\.77\.0\.2 --netmask 24 --gateway 10\.77\.0\.1/, arguments)
    status = local { |s| ask(s, { "cmd" => "status" }) }
    assert_equal [3, 3, 0, true], status.values_at("frames_up", "frames_down", "frames_dropped", "relaying")
  end

  def test_status_shows_the_atom
    start_connected
    answering = Thread.new { [answer(HELLO), answer("ok" => true, "password" => "secret")] }
    out, code = run_command("status")
    assert_equal(%w[hello wifi], answering.value.map { |request| request["cmd"] })
    assert_equal 0, code
    assert_match(/relay: +on/, out)
    assert_match(/voice: +none/, out)
    assert_match(/nunui-gw-0000, channel 6, ready/, out)
    refute_includes out, "secret"
    assert_match(/02:00:00:00:00:01/, out)
  end

  def test_status_shows_the_password_when_asked
    start_connected
    answering = Thread.new { [answer(HELLO), answer("ok" => true, "password" => "secret")] }
    out, code = run_command("status", "--show-password")
    answering.value
    assert_equal 0, code
    assert_match(/nunui-gw-0000, password secret, channel 6, ready/, out)
  end

  def test_setup_makes_a_key_once
    out, code = run_command("setup")
    assert_equal 0, code, out
    assert_match(/the AtomS3U is not connected/, out)
    path = File.join(@dir, "nunui-gateway/config.json")
    config = JSON.parse(File.read(path))
    key = config["gateway_key"]
    assert_match(/\A\h{64}\z/, key)
    assert_equal ["gateway_key"], config.keys
    assert_includes out, "\"gateway_key\": \"#{key}\",\n"
    assert_equal 0o600, File.stat(path).mode & 0o777
    # Only the channel changes, and what else is in the file stays.
    File.write(path, JSON.generate("gateway_key" => key, "passt" => "fd"))
    out, code = run_command("setup", "--channel", "3")
    assert_equal 0, code, out
    assert_equal({ "gateway_key" => key, "passt" => "fd", "channel" => 3 }, JSON.parse(File.read(path)))
    assert_match(/must be 0 to 11/, run_command("setup", "--channel", "12")[0])
  end

  def test_run_gives_the_key
    run_command("setup", "--channel", "3")
    key = JSON.parse(File.read(File.join(@dir, "nunui-gateway/config.json")))["gateway_key"]
    start_connected
    expected = { "cmd" => "configure", "key" => key, "channel" => 3 }
    assert_equal expected, answer("ok" => true).slice("cmd", "key", "channel")
    assert_equal ["voice", false], answer("ok" => true).values_at("cmd", "on")
    # Changed while it runs: the new one also after the AtomS3U starts again.
    setting = Thread.new { run_command("setup", "--channel", "0") }
    expected["channel"] = 0
    assert_equal expected, answer("ok" => true).slice("cmd", "key", "channel")
    assert_match(/the AtomS3U has the key/, setting.value[0])
    @console.write("\x1e@gw {\"event\":\"ready\"}\n")
    assert_equal expected, answer("ok" => false, "error" => "no").slice("cmd", "key", "channel")
    wait_for_log("does not take the key: no")
  end

  def test_setup_while_run_waits_for_the_atom
    File.unlink(File.join(@dir, "console"))
    start
    wait_for_log("waiting")
    out, code = run_command("setup")
    assert_equal 0, code, out
    assert_match(/`run` will give it the key/, out)
  end

  def test_send_and_recv
    start_connected
    answering = Thread.new { answer("ok" => true) }
    assert_equal ["", 0], run_command("send", "02:00:00:00:00:01", "はい")
    assert_equal ["02:00:00:00:00:01", "44Gv44GE"], answering.value.values_at("to", "data")
    answering = Thread.new { answer("ok" => false) }
    assert_equal ["nunui-gateway: it did not arrive at 02:00:00:00:00:01\n", 1], run_command("send", "02:00:00:00:00:01", "x")
    answering.join

    outputs = [[], ["--json"]].map { |options| IO.popen(@env, [PROGRAM, "recv", *options]) }
    # Each is there once `run` has taken its request.
    wait_for("both") { File.read("/proc/net/unix").scan(File.join(@dir, "nunui-gateway.sock")).size >= 3 }
    sleep 0.2
    event = %({"event":"recv","from":"02:00:00:00:00:01","data":"44Gv44GE","secure":true,"rssi":-40})
    @console.write("\x1e@gw {\"event\":\"ready\"}\n\x1e@gw #{event}\n")
    assert_equal ["02:00:00:00:00:01 はい\n", "#{event}\n"], outputs.map { |io| Timeout.timeout(5) { io.gets.force_encoding("UTF-8") } }
    outputs.each do |io|
      Process.kill(:INT, io.pid)
      io.close
      assert_equal 0, $?.exitstatus
    end
  end

  def write_config(config)
    FileUtils.mkdir_p(File.join(@dir, "nunui-gateway"))
    File.write(File.join(@dir, "nunui-gateway/config.json"), JSON.generate(config))
  end

  def nui_says(number, line)
    event = { "event" => "nunui", "from" => "02:00:00:00:00:01", "data" => ["nunui-voice #{number} #{line}"].pack("m0") }
    @console.write("\x1e@gw #{JSON.generate(event)}\n")
  end

  def spoken = File.exist?(@voice_log) ? File.readlines(@voice_log, chomp: true, encoding: "UTF-8") : []

  VOICE = { "command" => [File.expand_path("fake_voice.rb", __dir__), "-x"], "volume" => 7 }.freeze

  def test_it_says_what_the_nui_says
    write_config("gateway_key" => "a" * 64, "voice" => VOICE)
    start_connected
    assert_equal "configure", answer("ok" => true)["cmd"]
    assert_equal ["voice", true], answer("ok" => true).values_at("cmd", "on")
    wait_for("the program") { spoken == ["start -x", "#G7"] }
    nui_says(1, "こんにちわ。")
    assert_equal ["send", "02:00:00:00:00:01", ["nunui-done 1"].pack("m0")], answer("ok" => true).values_at("cmd", "to", "data")
    nui_says(2, "だめ")
    assert_equal ["nunui-done 2"].pack("m0"), answer("ok" => false)["data"]
    assert_equal ["start -x", "#G7", "こんにちわ。", "だめ"], spoken
    assert_equal "on", local { |s| ask(s, { "cmd" => "status" }) }["voice"]
    refute_includes log, "こんにちわ"

    # Switched while it runs, and the nui is not told, as it goes on sending.
    out, code = run_command("voice", "off")
    assert_equal 0, code, out
    assert_equal false, JSON.parse(File.read(File.join(@dir, "nunui-gateway/config.json")))["voice"]["on"]
    wait_for("the end of the program") { spoken.last == "end" || passts.size == 1 }
    nui_says(3, "きこえない。")
    assert_equal "off", local { |s| ask(s, { "cmd" => "status" }) }["voice"]
    assert_equal ["", 0], run_command("voice", "on").then { |text, status| [text.sub(/.*wrote .*\n/, ""), status] }
    wait_for("the program again") { spoken.count("start -x") == 2 }
    refute_includes spoken, "きこえない。"
    assert @console.quiet?(0.2)
    program = passts
    assert_equal 0, finish(:TERM)
    program.each { |pid| refute File.exist?("/proc/#{pid}") }
  end

  def test_it_tells_when_the_voice_is_switched
    write_config("gateway_key" => "a" * 64, "voice" => VOICE)
    start_connected
    2.times { answer("ok" => true) }
    wait_for("the program") { spoken.include?("#G7") }
    local do |s|
      assert ask(s, { "cmd" => "subscribe" })["ok"]
      ["off", "on"].each do |state|
        assert_equal 0, run_command("voice", state)[1]
        # Nothing between them, such as "failed" while the program starts.
        assert_equal({ "event" => "voice", "state" => state }, JSON.parse(s.gets))
      end
      write_config("gateway_key" => "a" * 64, "voice" => VOICE.merge("command" => [File.join(@dir, "none")]))
      assert_equal 0, run_command("voice", "on")[1]
      assert_equal({ "event" => "voice", "state" => "failed" }, JSON.parse(s.gets))
    end
  end

  def test_the_network_goes_on_when_the_voice_program_does_not_work
    write_config("gateway_key" => "a" * 64, "voice" => { "command" => [File.join(@dir, "none")] })
    start_connected
    wait_for_log("is not there: #{@dir}/none")
    wait_for_log("in 2 seconds")
    2.times { answer("ok" => false, "error" => "unknown command") }
    wait_for_log("does not pass on the voice: unknown command")
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
  end

  def test_wrong_voice_settings_do_not_end_it
    write_config("gateway_key" => "a" * 64, "voice" => { "command" => "say" })
    start_connected
    assert_match(/must be a list/, log)
    answer("ok" => true)
    assert_equal ["voice", false], answer("ok" => false, "error" => "unknown command").values_at("cmd", "on")
    assert_equal 1, run_command("voice", "on")[1]
    # Put right while it runs.
    write_config("gateway_key" => "a" * 64, "voice" => VOICE.merge("on" => false))
    assert_equal 0, run_command("voice", "on")[1]
    assert_equal ["voice", true], answer("ok" => true).values_at("cmd", "on")
    wait_for("the program") { spoken.include?("#G7") }
    refute_includes log, "unknown command"
  end

  def test_voice_without_run
    out, code = run_command("voice", "on")
    assert_equal 1, code
    assert_match(/no voice program yet/, out)
    write_config("gateway_key" => "a" * 64, "voice" => VOICE)
    out, code = run_command("voice", "off")
    assert_equal 0, code
    assert_match(/`run` is not running/, out)
    assert_equal 2, run_command("voice")[1]
  end

  def test_bootloader_goes_through_run
    start_connected
    answering = Thread.new { answer("ok" => true) }
    out, code = run_command("bootloader")
    assert_equal "bootloader", answering.value["cmd"]
    assert_equal ["", 0], [out, code]
    answering = Thread.new { answer("ok" => false, "error" => "unknown command") }
    out, code = run_command("bootloader")
    answering.join
    assert_equal ["nunui-gateway: unknown command\n", 1], [out, code]
  end

  def test_restart_without_run
    assert_equal ["nunui-gateway: the AtomS3U is not connected\n", 1], run_command("restart")
    show_ports
    answering = Thread.new do
      assert_equal "\n", @console.gets
      answer("ok" => true)
    end
    out, code = run_command("restart")
    assert_equal "restart", answering.value["cmd"]
    assert_equal ["", 0], [out, code]
  end

  def test_console
    show_ports
    terminal, slave = PTY.open
    before = `stty -g < #{slave.path}`
    @pid = spawn(@env, PROGRAM, "console", in: slave, out: slave, err: [@log, "a"])
    wait_for_log("Ctrl-] leaves")
    wait_for("raw mode") { `stty -g < #{slave.path}` != before }
    @console.write("$> \e[6n")
    assert_equal "$> \e[6n", Timeout.timeout(5) { terminal.readpartial(100) }
    # Ctrl-C is for the AtomS3U, and nothing is echoed here.
    terminal.write("ls\r\x03")
    assert_equal "ls\r\x03", @console.read(4)
    refute terminal.wait_readable(1.2)
    terminal.write("a\x1db")
    assert_equal 0, finish
    assert_equal "a", @console.read(1)
    assert @console.quiet?(0.2)
    assert_equal before, `stty -g < #{slave.path}`
  end

  def test_console_while_the_atom_goes_away
    show_ports
    terminal, slave = PTY.open
    before = `stty -g < #{slave.path}`
    @pid = spawn(@env, PROGRAM, "console", in: slave, out: slave, err: [@log, "a"])
    wait_for("raw mode") { `stty -g < #{slave.path}` != before }
    @console.unplug
    assert_equal 1, finish
    assert_includes log, "the AtomS3U is gone"
    assert_equal before, `stty -g < #{slave.path}`
    terminal.close
  end

  def test_a_signal_to_console_puts_the_terminal_back
    show_ports
    _terminal, slave = PTY.open
    before = `stty -g < #{slave.path}`
    @pid = spawn(@env, PROGRAM, "console", in: slave, out: slave, err: [@log, "a"])
    wait_for("raw mode") { `stty -g < #{slave.path}` != before }
    assert_equal 0, finish(:TERM)
    assert_equal before, `stty -g < #{slave.path}`
  end

  def test_console_leaves_the_port_to_run
    assert_equal ["nunui-gateway: the AtomS3U is not connected\n", 1], run_command("console")
    start_connected
    out, code = run_command("console")
    assert_match(/`nunui-gateway run` has the console/, out)
    assert_equal 1, code
  end

  def test_the_network_works_without_the_app_on_the_atom
    start
    3.times { assert_equal "@gw ", @console.gets[0, 4] }
    wait_for_log("app does not answer")
    @ethernet.read(4)
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
    # The app starts late, behind a log that has no end and is not UTF-8.
    @console.write("boot\xff\x1e@gw {\"event\":\"ready\",\"ok\":true}\r\n")
    wait_for_log("atom: boot".b)
  end

  def test_the_port_is_opened_again_when_frames_are_out_of_step
    start_connected
    @ethernet.write("\xff\xff\xff\xffrubbish".b)
    assert_equal START, @ethernet.read(4)
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
    assert_equal 1, local { |s| ask(s, { "cmd" => "status" }) }["reopened"]
    assert_equal 1, passt_starts
  end

  def test_it_gives_up_when_frames_stay_out_of_step
    start_connected
    4.times do
      @ethernet.write("\xff\xff\xff\xff".b)
      assert_equal START, @ethernet.read(4)
    end
    @ethernet.write("\xff\xff\xff\xff".b)
    assert_equal 1, finish
    assert_match(/stays out of step/, log)
  end

  def test_it_waits_for_the_atom_and_comes_back_after_a_replug
    File.unlink(File.join(@dir, "console"))
    start
    wait_for_log("No such file or directory, waiting")
    plug
    answer(HELLO)
    assert_equal START, @ethernet.read(4)
    assert_equal 1, passts.size
    @console.unplug
    @ethernet.unplug
    wait_for_log("the AtomS3U is gone")
    wait_for("the end of passt") { passts.empty? }
    refute local { |s| ask(s, { "cmd" => "hello" }) }["ok"]
    plug
    answer(HELLO)
    assert_equal START, @ethernet.read(4)
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
  end

  def test_passt_is_started_again
    start_connected
    wait_for("passt") { passt_starts == 1 }
    Process.kill(:KILL, passts[0].to_i)
    wait_for_log("starting it again")
    wait_for("another passt") { passt_starts == 2 }
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
  end

  def test_it_gives_up_when_passt_keeps_ending
    @env["FAKE_PASST_BROKEN"] = "1"
    start
    assert_equal 1, finish
    assert_match(/passt ended with 3, 5 times in a row/, log)
    assert_equal 5, passt_starts
  end

  def test_it_says_when_passt_is_missing
    @env["PATH"] = @dir
    start
    assert_equal 1, finish
    assert_match(/passt is not installed/, log)
  end

  def test_passt_can_make_the_socket
    Dir.mkdir(File.join(@dir, "nunui-gateway"))
    File.write(File.join(@dir, "nunui-gateway/config.json"), '{"passt":"socket"}')
    start_connected
    wait_for("the connection to passt") { local { |s| ask(s, { "cmd" => "status" }) }["relaying"] }
    @ethernet.write(frame(100))
    assert_equal frame(100), @ethernet.read(104)
    assert_match(/--one-off --socket/, File.read(@passt_log))
  end

  def test_signals_stop_it_and_nothing_stays_behind
    %i[TERM INT].each do |signal|
      start_connected
      passt = passts[0]
      assert_equal 0, finish(signal)
      refute File.exist?("/proc/#{passt}")
      refute File.exist?(File.join(@dir, "nunui-gateway.sock"))
      wait_for("the end of old data") { @ethernet.quiet?(0.1) }
    end
  end

  def test_passt_ends_with_a_killed_program
    start_connected
    passt = passts[0]
    Process.kill(:KILL, @pid)
    Process.wait(@pid)
    @pid = nil
    wait_for("the end of passt") { !File.exist?("/proc/#{passt}") || File.read("/proc/#{passt}/stat").include?(") Z ") }
    # A real port is free again once nobody has it open, but the tests do.
    @console.release
    @ethernet.release
    # The socket's file is still there, and does not keep the next one from starting.
    start_connected
  end

  def test_only_one_runs
    start_connected
    out, code = run_command("run")
    assert_equal 1, code
    assert_match(/another nunui-gateway is running/, out)
    assert File.exist?(File.join(@dir, "nunui-gateway.sock"))
  end

  def test_only_one_of_many_started_at_once_runs
    # An old socket file, which each of them would remove.
    UNIXServer.new(File.join(@dir, "nunui-gateway.sock")).close
    pids = Array.new(8) { spawn(@env, PROGRAM, "run", "--console", File.join(@dir, "none"), %i[out err] => [@log, "a"]) }
    wait_for("the end of all but one", seconds: 10) { pids.reject! { |pid| Process.wait(pid, Process::WNOHANG) }; pids.size <= 1 }
    assert_equal 1, pids.size
    assert_equal 7, log.scan("another nunui-gateway is running").size
    assert local { |s| ask(s, { "cmd" => "status" }) }["ok"]
  ensure
    pids&.each { |pid| Process.kill(:KILL, pid); Process.wait(pid) }
  end

  def test_programs_share_the_atom
    start_connected
    local do |one|
      local do |two|
        assert ask(two, { "cmd" => "subscribe", "id" => "s" })["ok"]
        one.puts('{"id":7,"cmd":"send","data":"AA=="}')
        assert_equal "AA==", answer("ok" => true)["data"]
        assert_equal({ "ok" => true, "re" => 7 }, JSON.parse(one.gets))
        @console.write(%(\x1e@gw {"event":"recv","data":"#{"A" * 2000}"}\n))
        assert_equal 2000, JSON.parse(two.gets)["data"].size
        refute one.wait_readable(0.1)
        refute ask(one, [1])["ok"]
      end
    end
  end

  def test_a_program_that_does_not_read_does_not_hold_the_network
    start_connected
    local do |s|
      assert ask(s, { "cmd" => "subscribe" })["ok"]
      400.times { @console.write(%(\x1e@gw {"event":"recv","data":"#{"A" * 2000}"}\n)) }
      @ethernet.write(frame(100))
      assert_equal frame(100), @ethernet.read(104, 2)
    end
  end

  def test_with_the_real_passt
    File.unlink(File.join(@bin, "passt"))
    skip "passt is not installed" unless system("command -v passt >/dev/null")
    start_connected
    @ethernet.write(length(dhcp_discover))
    offer = next_packet { |f| f[12, 2] == "\x08\0".b && f[23].ord == 17 && f[36, 2] == "\0\x44".b }
    assert_equal [10, 77, 0, 2], offer[58, 4].bytes
    server = TCPServer.new("127.0.0.1", 0)
    # ARP finds the gateway, and a SYN to it reaches this computer's 127.0.0.1.
    @ethernet.write(length(("\xff" * 6).b + MAC + [0x806, 1, 0x800, 6, 4, 1].pack("nnnCCn") + MAC + ATOM + ("\0" * 6) + HOST))
    gateway = next_packet { |f| f[12, 2] == "\x08\x06".b }[22, 6]
    @ethernet.write(length(syn(gateway, server.addr[1])))
    answer = next_packet { |f| f[12, 2] == "\x08\0".b && f[23].ord == 6 }
    assert_equal 0x12, answer[47].ord, "the answer to a SYN must be a SYN and ACK"
  end

  MAC = "\x02\0\0\0\0\x02".b
  HOST = [10, 77, 0, 1].pack("C4")
  ATOM = [10, 77, 0, 2].pack("C4")

  def length(frame)
    [frame.bytesize].pack("N") + frame
  end

  def next_packet
    loop do
      frame = @ethernet.read(@ethernet.read(4).unpack1("N"))
      return frame if yield frame
    end
  end

  def checksum(data)
    data += "\0" if data.size.odd?
    sum = data.unpack("n*").sum
    sum = (sum & 0xffff) + (sum >> 16) while sum > 0xffff
    ~sum & 0xffff
  end

  def ip(to, source, destination, protocol, body)
    header = [0x45, 0, 20 + body.bytesize, 1, 0, 64, protocol, 0].pack("CCnnnCCn") + source + destination
    header[10, 2] = [checksum(header)].pack("n")
    to + MAC + "\x08\0".b + header + body
  end

  def dhcp_discover
    body = [1, 1, 6, 0, 7, 0, 0x8000].pack("CCCCNnn") + "\0" * 16 + MAC + "\0" * 202 +
           "\x63\x82\x53\x63\x35\x01\x01\xff".b + "\0" * 56
    ip(("\xff" * 6).b, "\0" * 4, "\xff".b * 4, 17, [68, 67, 8 + body.bytesize, 0].pack("n4") + body)
  end

  def syn(to, port)
    segment = [40_000, port, 100, 0, 0x50, 2, 8192, 0, 0].pack("nnNNCCnnn")
    segment[16, 2] = [checksum(ATOM + HOST + [6, segment.bytesize].pack("nn") + segment)].pack("n")
    ip(to, ATOM, HOST, 6, segment)
  end
end
