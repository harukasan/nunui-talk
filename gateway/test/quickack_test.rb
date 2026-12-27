# Loads mrbgems/nunui-gateway/preload/quickack.c into a program, and looks when
# the connection's ACK reaches the server: accept waits for it.
require "minitest/autorun"
require "rbconfig"
require "socket"
require "tmpdir"

class QuickAckTest < Minitest::Test
  SOURCE = File.expand_path("../mrbgems/nunui-gateway/preload/quickack.c", __dir__)
  # Connects, and speaks 60 ms later.
  CLIENT = 'require "socket"; s = TCPSocket.new("127.0.0.1", ARGV[0].to_i); sleep 0.06; s.write("hello"); s.read'

  def setup
    skip "Linux only" unless RUBY_PLATFORM.include?("linux")
    @server = TCPServer.new("127.0.0.1", 0)
  end

  def teardown = @server&.close

  # The ms from the client's connection to the ACK, seen from what it says then.
  def ms_from_ack_to_data(port_of_library)
    Dir.mktmpdir do |dir|
      library = File.join(dir, "quickack.so")
      assert system("cc", "-shared", "-fPIC", "-Wall", "-Wextra", "-Werror", "-DQUICKACK_PORT=#{port_of_library}", "-o", library, SOURCE)
      pid = spawn({ "LD_PRELOAD" => library }, RbConfig.ruby, "--disable-gems", "-e", CLIENT, @server.addr[1].to_s)
      socket = @server.accept
      accepted = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      assert_equal "hello", socket.readpartial(5)
      ms = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - accepted) * 1000
      socket.close
      Process.wait(pid)
      assert_predicate $?, :success?
      ms
    end
  end

  def test_the_ack_comes_with_the_first_data
    assert_operator ms_from_ack_to_data(@server.addr[1]), :<, 30
  end

  def test_other_ports_are_left_alone
    assert_operator ms_from_ack_to_data(1), :>, 30
  end
end
