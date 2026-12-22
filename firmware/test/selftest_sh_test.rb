# Runs tools/selftest.sh against a pseudo terminal that plays the board's side
# of the serial console.
require "minitest/autorun"
require "pty"
require "io/console"
require "open3"

class SelftestShTest < Minitest::Test
  SCRIPT = File.expand_path("../../tools/selftest.sh", __dir__)
  RESULT = "selftest: begin\r\nselftest: PASS integer 8 cases\r\n" \
           "selftest: FAIL wifi not connected\r\n" \
           "selftest: done pass=1 fail=1 skip=0 in 10ms\r\n"
  PASSED = "selftest: begin\r\nselftest: done pass=1 fail=0 skip=0 in 10ms\r\n"

  # The board's side: what the script sent, and a way to wait for it.
  class Board
    attr_reader :received

    def initialize(master)
      @master = master
      @received = +""
    end

    def write(text) = @master.write(text)

    # Waits for text from the script. Every `every` seconds meanwhile, writes
    # `repeat` (as the board's retry lines).
    def wait_for(text, timeout: 10, repeat: nil, every: 2)
      deadline = now + timeout
      next_repeat = now
      until @received.include?(text)
        raise "no #{text.inspect} from the script, got #{@received.inspect}" if now > deadline
        if repeat && now >= next_repeat
          write(repeat)
          next_repeat = now + every
        end
        read_some
      end
    end

    def count(text) = @received.scan(text).size

    private

    def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    def read_some
      return unless @master.wait_readable(0.1)
      @received << @master.read_nonblock(1024)
    rescue IO::WaitReadable, EOFError
    end
  end

  # Runs the script on a new pseudo terminal while the block plays the board,
  # and returns the script's stdout, stderr and status.
  def run_script
    PTY.open do |master, slave|
      slave.raw!
      board = Board.new(master)
      out = err = status = nil
      Open3.popen3({ "PORT" => slave.path, "TIMEOUT" => "30" }, "bash", SCRIPT, pgroup: true) do |stdin, stdout, stderr, thread|
        stdin.close
        @pgid = thread.pid
        readers = [stdout, stderr].map { |io| Thread.new { io.read rescue IOError } }
        begin
          yield board
        rescue
          Process.kill(:TERM, -@pgid)
          raise
        end
        status = thread.value
        out, err = readers.map(&:value)
      end
      [out, err, status, board]
    end
  end

  # Whether a process of the script's group, such as its cat, is left.
  def left_behind?
    Process.kill(0, -@pgid)
    true
  rescue Errno::ESRCH
    false
  end

  def test_skips_the_wifi_at_boot_and_runs_the_test_in_the_shell
    out, err, status, board = run_script do |b|
      b.write("Connecting to WiFi network: x. Timeout in 10 seconds...\r\n")
      b.wait_for("\x03", repeat: "Connection timed out. Retrying...\r\n", every: 1.5)
      # The shell's queries to the terminal come before its line.
      b.write("Interrupted. Continuing without WiFi.\r\nnui: no Wi-Fi, starting the shell\r\n" \
              "\e[5n\e[2J\e[1;1H\e[5nStarting shell...\r\n#{'x' * 1500}\r\n\e[1G$> ")
      b.wait_for("/home/selftest.mrb\r")
      b.write(RESULT)
    end
    assert_equal 1, status.exitstatus
    assert_includes err, "skipping it with Ctrl-C"
    assert_includes out, "selftest: FAIL wifi not connected"
    assert_equal 1, board.count("/home/selftest.mrb\r")
    refute left_behind?
  end

  def test_asks_the_waiting_nui
    out, _err, status, board = run_script do |b|
      b.wait_for("selftest\r")
      # Quiet for longer than a read's timeout: not a lost port.
      sleep 2.5
      b.write(PASSED)
    end
    assert_equal 0, status.exitstatus
    assert_includes out, "selftest: done pass=1 fail=0"
    assert_equal 0, board.count("\x03")
    refute left_behind?
  end

  def test_asks_the_shell_once
    _out, _err, status, board = run_script do |b|
      b.wait_for("selftest\r")
      # Both call for the test in the shell: it is asked once.
      b.write("selftest\r\nselftest: command not found (RuntimeError)\r\n\e[5nStarting shell...\r\n$> ")
      b.wait_for("/home/selftest.mrb\r")
      sleep 1.5
      b.write(RESULT)
    end
    assert_equal 1, status.exitstatus
    assert_equal 1, board.count("/home/selftest.mrb\r")
    refute left_behind?
  end
end
