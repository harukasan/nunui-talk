require_relative "test_helper"
require "tmpdir"

class PartsTest < Minitest::Test
  Sys = NunuiGateway::Sys
  CONSOLE = 7

  def setup
    Sys.reset
    @answers = []
  end

  def answered(message, reply)
    @answers << [message["cmd"], reply]
  end

  def console
    @console ||= NunuiGateway::AtomConsole.new.tap { |c| c.attach(CONSOLE) }
  end

  def hear(text)
    Sys.incoming[CONSOLE] << +text
    console.receive
    events = []
    while (event = console.next_event)
      events << event
    end
    events
  end

  def requests
    Sys.written[CONSOLE].lines.map { |line| JSON.parse(line.delete_prefix("@gw ")) }
  end

  def test_ports_are_found_by_the_names_udev_gives
    Sys.names = %w[usb-Espressif_USB_JTAG_serial_debug_unit_X-if00 usb-nunui_nunui-gateway_X-if02 usb-nunui_nunui-gateway_X-if00]
    assert_equal ["/d/usb-nunui_nunui-gateway_X-if00", "/d/usb-nunui_nunui-gateway_X-if02"], NunuiGateway::Ports.find("/d")
    Sys.names = %w[usb-nunui_nunui-gateway_X-if00]
    assert_nil NunuiGateway::Ports.find("/d")
  end

  def test_lines_are_cut_from_pieces
    lines = NunuiGateway::Lines.new
    lines << "on" << "e\r\n\ntw"
    assert_equal ["one", "", nil], [lines.take, lines.take, lines.take]
    lines << "o\n"
    assert_equal "two", lines.take
    refute lines.too_long?
    lines << "x" * 9000
    assert lines.too_long?
    assert_equal 9000, lines.drain.size
  end

  # The AtomS3U would not see the end of it before the next write.
  def test_no_write_to_usb_ends_in_a_full_packet
    [1, 63, 64, 65, 128, 512, 1518].each do |size|
      Sys.reset
      data = ("\xe3\x81\x82".b * size).byteslice(0, size)
      assert NunuiGateway.write_usb(CONSOLE, data)
      assert_equal data, Sys.written[CONSOLE].b
      assert(Sys.writes[CONSOLE].none? { |written| written % 64 == 0 }, "#{size} bytes")
    end
  end

  def test_options
    parse = ->(*argv) { NunuiGateway.parse_options(argv, ["--ethernet"], ["--verbose"]) }
    assert_equal({}, parse.call)
    assert_equal({ "--ethernet" => "/dev/x", "--verbose" => true }, parse.call("--verbose", "--ethernet", "/dev/x"))
    assert_nil parse.call("--ethernet")
    assert_nil parse.call("/dev/x")
  end

  def test_config
    Dir.mktmpdir do |dir|
      path = File.join(dir, "config.json")
      assert_equal({}, NunuiGateway.load_config(path))
      File.write(path, '{"passt": "socket"}')
      assert_equal({ "passt" => "socket" }, NunuiGateway.load_config(path))
      File.write(path, '{"passt": "tap"}')
      assert_raises(NunuiGateway::Error) { NunuiGateway.load_config(path) }
      File.write(path, "[")
      assert_raises(NunuiGateway::Error) { NunuiGateway.load_config(path) }
    end
  end

  def test_requests_go_out_one_at_a_time
    console.request({ "cmd" => "hello" }, self)
    console.request({ "cmd" => "send", "id" => 99 }, self)
    console.step(0)
    console.step(10)
    assert_equal [{ "cmd" => "hello", "id" => 1 }], requests
    assert_empty hear(%(@gw {"re":1,"ok":true}\n))
    console.step(20)
    assert_equal({ "cmd" => "send", "id" => 2 }, requests.last)
    assert_equal [["hello", { "re" => 1, "ok" => true }]], @answers
  end

  def test_a_late_answer_is_not_taken_for_the_next_one
    console.request({ "cmd" => "one" }, self)
    console.request({ "cmd" => "two" }, self)
    console.step(0)
    assert_equal 2000, console.deadline
    console.step(2000)
    assert_equal ["one"], @answers.map(&:first)
    refute @answers[0][1]["ok"]
    hear(%(@gw {"re":1,"ok":true}\n))
    assert_equal 1, @answers.size
    hear(%(@gw {"re":2,"ok":true}\n))
    assert_equal ["two", true], [@answers[1][0], @answers[1][1]["ok"]]
  end

  def test_an_answer_is_found_among_the_logs
    Sys.incoming[CONSOLE] << +"boot\n@gw {\"event\":\"ready\"}\n@g" << nil << +"w {\"re\":1,\"ok\":true}\n"
    assert_equal({ "re" => 1, "ok" => true }, NunuiGateway::Request.ask(CONSOLE, { "cmd" => "bootloader" }, "@gw "))
    assert_equal [{ "id" => 1, "cmd" => "bootloader" }], requests
    Sys.incoming[CONSOLE] << +""
    assert_nil NunuiGateway::Request.ask(CONSOLE, { "cmd" => "bootloader" }, "@gw ")
  end

  def test_events_and_logs_are_told_apart
    events = hear(%(I (12) boot\n@gw {"event":"ready"}\n@gw {"eve\n@gw 5\n$> @gw {"id":1,"cmd":"hello"}\n@gw {"id":1,"cmd":"hello"}\n))
    assert_equal [{ "event" => "ready" }], events
    assert_equal ['atom: I (12) boot', 'atom: @gw {"eve', "atom: @gw 5",
                  'atom: $> @gw {"id":1,"cmd":"hello"}', 'atom: @gw {"id":1,"cmd":"hello"}'], Sys.written[2].lines.map(&:chomp)
  end

  def test_everybody_gets_an_answer_when_the_atom_goes
    console.request({ "cmd" => "one" }, self)
    console.request({ "cmd" => "two" }, self)
    console.step(0)
    console.fail_all
    console.request({ "cmd" => "three" }, self)
    assert_equal %w[one two three], @answers.map(&:first)
    assert(@answers.none? { |_, reply| reply["ok"] })
  end

  def test_too_many_requests_are_refused
    33.times { |i| console.request({ "cmd" => i.to_s }, self) }
    assert_equal ["32"], @answers.map(&:first)
  end
end
