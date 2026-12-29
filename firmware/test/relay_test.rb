require_relative "test_helper"
require "nui/voice"

require "nui/voice_relay"
require "nui/relay_board"

# What the relay board logs, kept out of the test output.
class RelayBoard
  def self.log = (@log ||= [])
  def puts(line) = RelayBoard.log << line
end

NUI = "aa:bb:cc:dd:ee:ff"
RELAY_BOARD = "12:34:56:78:9a:bc"
KEY = "00112233445566778899aabbccddeeff"

class VoiceRelayTest < Minitest::Test
  def setup
    ESPNow.reset
    Machine.millis = 0
    @uart = FakeUART.new
    Voice.instance_variable_set(:@uart, @uart)
    Voice.instance_variable_set(:@busy, false)
  end

  def teardown
    Voice.relay = nil
  end

  def lines
    ESPNow.written.map { |_, data| VoiceRelay.decode(data)[1] }
  end

  def test_no_relay_without_the_config
    assert_nil VoiceRelay.from({ "host" => "example.com" })
  end

  def test_speech_chime_speed_and_pitch_go_to_the_relay_board_but_not_the_volume
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    Voice.volume = 8
    Voice.say("こんにちわ。")
    Voice.chime(1)
    Voice.speed = 6
    Voice.pitch = 4
    Voice.version
    Voice.reset
    assert_equal ["こんにちわ。", "#J1", "#S6", "#F4"], lines
    assert_equal [RELAY_BOARD], ESPNow.written.map(&:first).uniq
    assert_equal({ RELAY_BOARD => nil }, ESPNow.own_peers)
  end

  def test_the_relay_board_gets_the_kana_as_the_atmc071_does
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    Voice.say("ツヅク 3かい")
    assert_equal ["つずく<NUMK VAL=3>かい。\n"], @uart.written
    assert_equal ["つずく<NUMK VAL=3>かい。"], lines
  end

  def test_stop_goes_to_the_relay_board
    Voice.relay = VoiceRelay.from({ "relay_to" => "broadcast" })
    @uart = SilentUART.new
    Voice.instance_variable_set(:@uart, @uart)
    Voice.start("ながい/おはなし。")
    Voice.stop
    assert_equal ["ながい/おはなし。", "$"], lines
    assert_equal [ESPNow::BROADCAST], ESPNow.written.map(&:first).uniq
    assert_empty ESPNow.own_peers
  end

  def test_stop_goes_to_the_relay_board_even_after_the_nui_has_finished
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    Voice.stop
    assert_equal ["$"], lines
    assert_empty @uart.written
  end

  def test_the_mac_may_be_written_another_way
    ["12-34-56-78-9A-BC", "123456789abc"].each do |mac|
      ESPNow.reset
      VoiceRelay.from({ "relay_to" => mac })
      assert_equal({ RELAY_BOARD => nil }, ESPNow.own_peers)
    end
    assert_raises(ArgumentError) { VoiceRelay.mac("12:34:56:78:9a") }
    assert_raises(ArgumentError) { VoiceRelay.mac("12:34:56:78:9a:bg") }
  end

  def test_the_key_adds_the_relay_board_encrypted
    VoiceRelay.from({ "relay_to" => RELAY_BOARD, "relay_key" => KEY })
    assert_equal({ RELAY_BOARD => KEY }, ESPNow.own_peers)
    assert_empty ESPNow.peers
  end

  def test_broadcast_cannot_be_encrypted
    assert_raises(ArgumentError) { VoiceRelay.from({ "relay_to" => "broadcast", "relay_key" => KEY }) }
  end

  def test_the_voice_goes_to_a_gateway_that_takes_it
    ESPNow.on_gateway = true
    assert_nil VoiceRelay.from({})
    assert_empty ESPNow.running, "a radio that nobody needs must be able to sleep"
    ESPNow.gateway_takes_voice = true
    Voice.relay = VoiceRelay.from({ "relay_to" => "" })
    muted do
      Voice.start("ながい/おはなし。")
      assert_equal [[ESPNow::GATEWAY, "nunui-voice 1 ながい/おはなし。"]], ESPNow.written
      # Only the gateway knows the key.
      ESPNow.own_inbox << [ESPNow::GATEWAY, VoiceRelay.done(1), false]
      assert Voice.speaking?
      ESPNow.own_inbox << [ESPNow::GATEWAY, VoiceRelay.done(1), true]
      refute Voice.speaking?
    end
    # A code can still talk with it.
    assert_equal ESPNow::GATEWAY, ESPNow.gateway.mac
    assert ESPNow.gateway.send("hi")
  end

  def test_the_nui_s_own_setting_wins_over_the_gateway
    ESPNow.on_gateway = true
    ESPNow.gateway_takes_voice = true
    VoiceRelay.from({ "relay_to" => RELAY_BOARD, "relay_key" => KEY })
    assert_equal({ RELAY_BOARD => KEY }, ESPNow.own_peers)
  end

  def test_no_relay_when_wifi_is_lost_meanwhile
    assert_nil VoiceRelay.to_gateway
  end

  def test_a_failed_send_does_not_stop_the_nui
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    ESPNow.fail_sends = true
    Voice.say("こんにちわ。")
    assert_equal ["こんにちわ。\n"], @uart.written
  end

  def test_sequence_numbers_go_round
    relay = VoiceRelay.new(RELAY_BOARD)
    relay.instance_variable_set(:@seq, VoiceRelay::MAX_SEQ)
    relay.call("あ。")
    assert_equal [1, "あ。"], VoiceRelay.decode(ESPNow.written.last[1])
  end

  def muted
    Voice.mute = true
    capture_io { yield }
  ensure
    Voice.mute = false
  end

  def test_a_muted_nui_goes_on_when_the_relay_board_has_said_the_line
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    muted do
      Voice.start("ながい/おはなし。")
      seq = VoiceRelay.decode(ESPNow.written.last[1])[0]
      sleep_ms(100)
      assert Voice.speaking?
      ESPNow.own_inbox << [RELAY_BOARD, VoiceRelay.done(seq), false]
      refute Voice.speaking?
    end
    assert_empty @uart.written
    assert_equal ["ながい/おはなし。"], lines
  end

  def test_a_muted_nui_does_not_wait_for_a_relay_board_that_did_not_get_the_line
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    out = muted do
      Voice.start("あ。")
      ESPNow.result = 0
      assert Voice.speaking?
      ESPNow.result = -1
      sleep_ms(2 * Voice::MUTED_MS_PER_CHAR)
      refute Voice.speaking?
      Voice.start("い。")
      sleep_ms(2 * Voice::MUTED_MS_PER_CHAR)
      refute Voice.speaking?
    end
    assert_equal 1, out[0].scan("the relay board did not get it").size
  end

  def test_a_muted_nui_waits_a_little_longer_than_guessed_for_the_relay_board
    Voice.relay = VoiceRelay.from({ "relay_to" => RELAY_BOARD })
    muted do
      Voice.start("あ。")
      sleep_ms(2 * Voice::MUTED_MS_PER_CHAR)
      assert Voice.speaking?
      sleep_ms(Voice::RELAY_GRACE_MS)
      refute Voice.speaking?
    end
  end

  def test_a_muted_nui_does_not_wait_for_broadcast
    Voice.relay = VoiceRelay.from({ "relay_to" => "broadcast" })
    muted do
      Voice.start("あ。")
      sleep_ms(2 * Voice::MUTED_MS_PER_CHAR)
      refute Voice.speaking?
    end
  end

  def test_a_line_that_arrived_stays_so_after_its_ticket_is_forgotten
    relay = VoiceRelay.new(RELAY_BOARD)
    seq = relay.call("あ。")
    assert_equal :waiting, relay.state(seq)
    # A code has sent so many messages since that ESPNow does not know it.
    ESPNow.result = -1
    assert_equal :waiting, relay.state(seq)
  end

  def test_the_messages_of_a_code_are_left_to_it
    relay = VoiceRelay.new(RELAY_BOARD)
    ESPNow.inbox << [NUI, "hello", false, -50]
    relay.state(relay.call("あ。"))
    assert_equal [NUI, "hello", false, -50], ESPNow.recv
  end

  def test_an_answer_left_from_before_a_restart_is_not_taken_for_the_new_line
    relay = VoiceRelay.new(RELAY_BOARD)
    ESPNow.own_inbox << [RELAY_BOARD, VoiceRelay.done(1), false]
    seq = relay.call("あ。")
    assert_equal 1, seq
    assert_equal :waiting, relay.state(seq)
  end

  def test_only_the_relay_board_can_say_it_has_finished
    relay = VoiceRelay.new(RELAY_BOARD, KEY)
    seq = relay.call("あ。")
    ESPNow.own_inbox << [NUI, VoiceRelay.done(seq), true]
    ESPNow.own_inbox << [RELAY_BOARD, VoiceRelay.done(seq), false]
    assert_equal :waiting, relay.state(seq)
    ESPNow.own_inbox << [RELAY_BOARD, VoiceRelay.done(seq), true]
    assert_equal :done, relay.state(seq)
  end

  def test_decode_takes_only_its_own_messages
    assert_equal [12, "<NUMK VAL=3 COUNTER=コ>だよ。"], VoiceRelay.decode("nunui-voice 12 <NUMK VAL=3 COUNTER=コ>だよ。")
    assert_nil VoiceRelay.decode("hello")
    assert_nil VoiceRelay.decode("nunui-voice 12")
  end
end

# Never answers, as the ATMC071 while it speaks a long line.
class SilentUART < FakeUART
  def write(data)
    @written << data
    @pending << "E255\n>" if data == "$"
  end
end

class RelayBoardTest < Minitest::Test
  def setup
    ESPNow.reset
    ESPNow.start # as run does
    RelayBoard.log.clear
    Machine.millis = 0
    @uart = SilentUART.new
    Voice.instance_variable_set(:@uart, @uart)
    Voice.instance_variable_set(:@busy, false)
    Voice.relay = nil
  end

  def relay_board(config = {})
    RelayBoard.new({ "role" => "relay" }.merge(config))
  end

  def packet(seq, line, from: NUI, secure: false)
    [from, VoiceRelay.encode(seq, line), secure]
  end

  def test_speaks_what_comes_and_waits_for_the_prompt_before_the_next
    b = relay_board
    b.take(*packet(1, "こんにちわ。"))
    b.take(*packet(2, "げんき？"))
    b.speak_next
    assert_equal ["こんにちわ。\n"], @uart.written
    b.speak_next
    assert_equal ["こんにちわ。\n"], @uart.written
    @uart.instance_variable_get(:@pending) << ">"
    b.speak_next
    assert_equal ["こんにちわ。\n", "げんき？\n"], @uart.written
  end

  def answers
    ESPNow.written.map { |to, data| [to, VoiceRelay.decode_done(data)] }
  end

  def test_it_tells_the_nui_when_it_has_said_each_line_but_not_a_setting
    b = relay_board
    b.take(*packet(1, "#S6"))
    b.take(*packet(2, "こんにちわ。"))
    b.take(*packet(3, "#J1"))
    pending = @uart.instance_variable_get(:@pending)
    b.speak_next
    pending << ">"
    b.speak_next
    assert_empty ESPNow.written
    pending << ">"
    b.speak_next
    assert_equal [[NUI, 2]], answers
    pending << ">"
    b.speak_next
    assert_equal [[NUI, 2], [NUI, 3]], answers
    assert_equal({ NUI => nil }, ESPNow.own_peers)
  end

  def test_a_line_that_was_stopped_gets_no_answer
    b = relay_board
    b.take(*packet(1, "ながい/おはなし。"))
    b.speak_next
    b.take(*packet(2, "$"))
    b.speak_next
    assert_empty ESPNow.written
  end

  def test_the_answer_to_a_nui_with_the_key_uses_its_peer
    b = relay_board("relay_from" => NUI, "relay_key" => KEY)
    ESPNow.add_own_peer(NUI, key: KEY)
    b.take(*packet(1, "こんにちわ。", secure: true))
    b.speak_next
    @uart.instance_variable_get(:@pending) << ">"
    b.speak_next
    assert_equal [[NUI, 1]], answers
    assert_equal({ NUI => KEY }, ESPNow.own_peers)
  end

  def test_a_message_sent_twice_is_spoken_once
    b = relay_board
    b.take(*packet(1, "こんにちわ。"))
    b.take(*packet(1, "こんにちわ。"))
    assert_equal ["こんにちわ。"], b.queue
    Machine.millis += RelayBoard::REPEAT_MS + 1
    b.take(*packet(1, "こんにちわ。"))
    assert_equal ["こんにちわ。", "こんにちわ。"], b.queue
  end

  def test_stop_stops_and_drops_what_waits_but_the_speed_and_pitch
    b = relay_board
    b.take(*packet(1, "ながい/おはなし。"))
    b.speak_next
    b.take(*packet(2, "つぎ。"))
    b.take(*packet(3, "#S7"))
    b.take(*packet(4, "#J1"))
    b.take(*packet(5, "#F3"))
    b.take(*packet(6, "$"))
    assert_equal ["#S7", "#F3"], b.queue
    assert_equal ["ながい/おはなし。\n", "$"], @uart.written
    refute Voice.speaking?
  end

  def test_hears_only_its_nui
    b = relay_board("relay_from" => "AA-BB-CC-DD-EE-FF")
    b.take(*packet(1, "ほかの/ぬい。", from: RELAY_BOARD))
    b.take(*packet(1, "こんにちわ。"))
    assert_equal ["こんにちわ。"], b.queue
  end

  def test_a_wrong_mac_is_found_at_start
    assert_raises(ArgumentError) { relay_board("relay_from" => "aa:bb:cc:dd:ee") }
  end

  def test_with_a_key_only_messages_whose_hmac_checked_are_heard
    b = relay_board("relay_from" => NUI, "relay_key" => KEY)
    b.take(*packet(1, "ひらぶん。", secure: false))
    b.take(*packet(2, "あんごう。", secure: true))
    assert_equal ["あんごう。"], b.queue
  end

  def test_only_what_the_nui_sends_goes_to_the_atmc071
    b = relay_board
    b.take(*packet(1, "#G9"))
    b.take(*packet(2, "#V"))
    b.take(*packet(3, "あ。\nい。"))
    b.take(*packet(4, "あ。\rい。"))
    b.take(*packet(5, "あ" * 400))
    b.take(*packet(6, "#J1"))
    assert_equal ["#J1"], b.queue
  end

  def test_a_message_sent_again_after_another_sender_is_spoken_once
    b = relay_board
    b.take(*packet(1, "あ。", from: NUI))
    b.take(*packet(1, "い。", from: RELAY_BOARD))
    b.take(*packet(1, "あ。", from: NUI))
    assert_equal ["あ。", "い。"], b.queue
  end

  def test_a_stop_sent_again_does_not_drop_what_came_after_it
    b = relay_board
    b.take(*packet(1, "$", from: NUI))
    b.take(*packet(1, "い。", from: RELAY_BOARD))
    b.take(*packet(2, "あ。", from: NUI))
    b.take(*packet(1, "$", from: NUI))
    assert_equal ["い。", "あ。"], b.queue
  end

  def test_many_senders_do_not_fill_the_memory
    b = relay_board
    100.times { |i| b.take(*packet(1, "あ。", from: format("02:00:00:00:%02x:%02x", i / 256, i % 256))) }
    assert_equal RelayBoard::MAX_QUEUE, b.queue.size
    assert_equal RelayBoard::MAX_RECENT, b.instance_variable_get(:@recent).size
    Machine.millis += RelayBoard::REPEAT_MS
    b.take(*packet(2, "い。"))
    assert_equal 1, b.instance_variable_get(:@recent).size
  end

  def test_a_key_needs_the_nui
    assert_raises(ArgumentError) { relay_board("relay_key" => KEY) }
  end

  def test_other_messages_are_ignored
    b = relay_board
    b.take(NUI, "hello", false)
    assert_empty b.queue
  end

  def test_the_queue_keeps_the_latest_lines
    b = relay_board
    (1..RelayBoard::MAX_QUEUE + 2).each { |i| b.take(*packet(i, "#{i}。")) }
    assert_equal RelayBoard::MAX_QUEUE, b.queue.size
    assert_equal "3。", b.queue.first
  end

  def test_a_full_queue_keeps_the_speed_and_pitch
    b = relay_board
    b.take(*packet(1, "#S7"))
    (2..RelayBoard::MAX_QUEUE + 2).each { |i| b.take(*packet(i, "#{i}。")) }
    assert_equal RelayBoard::MAX_QUEUE, b.queue.size
    assert_equal ["#S7", "4。"], b.queue.first(2)
  end

  def test_a_silent_atmc071_does_not_hold_the_relay_board_for_ever
    b = relay_board
    b.take(*packet(1, "こんにちわ。"))
    b.speak_next
    b.take(*packet(2, "つぎ。"))
    Machine.millis += Voice::TIMEOUT_MS + 1
    b.speak_next
    b.speak_next
    assert_equal ["こんにちわ。\n", "$", "つぎ。\n"], @uart.written
  end

  def test_ctrl_c_ends_listening_after_what_came_before_it
    b = relay_board
    ESPNow.own_inbox << packet(1, "こんにちわ。")
    Machine.signals = [nil, :INT]
    b.listen
    assert_equal ["こんにちわ。\n"], @uart.written
    assert_equal "relay board: Ctrl-C, starting the shell", RelayBoard.log.last
  ensure
    Machine.signals = []
  end

  def test_logs_what_it_hears_and_why_it_drops
    b = relay_board("relay_from" => NUI)
    b.take(*packet(1, "こんにちわ。"))
    b.take(*packet(2, "ほかの/ぬい。", from: RELAY_BOARD))
    b.take(*packet(3, "#G9"))
    assert_equal ["relay board: heard 1 こんにちわ。",
                  "relay board: dropped from #{RELAY_BOARD}, not #{NUI}",
                  'relay board: dropped 3 "#G9", which is not relayed'], RelayBoard.log
  end
end
