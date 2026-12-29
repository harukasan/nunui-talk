require_relative "test_helper"
require "nui/device"
require "tmpdir"

class DeviceRequestTest < Minitest::Test
  def setup
    DeviceRequest.instance_variable_set(:@asked, 0)
    DeviceRequest.instance_variable_set(:@done, 0)
    DeviceRequest.instance_variable_set(:@request, nil)
    DeviceRequest.instance_variable_set(:@result, nil)
  end

  # What the code's task does in call, up to the wait.
  def request(*request)
    DeviceRequest.instance_variable_set(:@request, request)
    DeviceRequest.instance_variable_set(:@asked, DeviceRequest.instance_variable_get(:@asked) + 1)
  end

  def test_the_loop_gets_the_request_and_the_code_gets_the_result
    request(:listen, ["ぐー", "ちょき"], 8)
    assert DeviceRequest.pending?
    served = nil
    DeviceRequest.serve do |kind, choices, seconds|
      served = [kind, choices, seconds]
      "ちょき"
    end
    assert_equal [:listen, ["ぐー", "ちょき"], 8], served
    refute DeviceRequest.pending?
    assert_equal "ちょき", DeviceRequest.instance_variable_get(:@result)
  end

  def test_call_returns_once_the_loop_has_served_it
    # The loop has served request 1 already, so call does not wait.
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, "ぐー")
    assert_equal "ぐー", listen(["ぐー"])
    assert_equal [:listen, ["ぐー"], 8, nil, nil, false], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_asks_for_a_number_or_a_word
    DeviceRequest.instance_variable_set(:@done, 2)
    listen(number: true)
    assert_equal [:listen, nil, 8, "number", nil, false], DeviceRequest.instance_variable_get(:@request)
    listen(word: true, seconds: 10, start: "り")
    assert_equal [:listen, nil, 10, "word", "り", false], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_asks_for_an_answer_other_than_the_choices
    DeviceRequest.instance_variable_set(:@done, 1)
    listen(["いいよ"], other: true)
    assert_equal [:listen, ["いいよ"], 8, nil, nil, true], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_takes_other_only_with_choices
    assert_raises(ArgumentError) { listen(other: true) }
    assert_raises(ArgumentError) { listen(word: true, other: true) }
    refute DeviceRequest.pending?
  end

  def test_listen_takes_one_mode
    assert_raises(ArgumentError) { listen(["ぐー"], number: true) }
    assert_raises(ArgumentError) { listen(number: true, word: true) }
    assert_raises(ArgumentError) { listen(start: "り") }
    assert_raises(ArgumentError) { listen(word: true, start: "りん") }
    refute DeviceRequest.pending?
  end

  # Records what Light sets, as the Lightstick would take it.
  class FakeStick
    attr_accessor :color, :level, :attached
    attr_reader :polls

    def initialize
      @polls = 0
      @attached = true
    end

    def poll = (@polls += 1)
    def attached? = @attached
  end

  def with_stick
    stick = FakeStick.new
    Light.stick = stick
    yield stick
  ensure
    Light.stick = nil
  end

  def test_light_sets_the_lightstick_itself_and_shows_it_at_once
    with_stick do |stick|
      Light.color(255, 0, 128)
      assert_equal [255, 0, 128], stick.color
      assert_equal 1, stick.polls
      Light.off
      assert_equal [0, 0, 0], stick.color
      refute DeviceRequest.pending?
      assert_nil Light::LOCK.owner
    end
  end

  def test_light_brightness_is_zero_to_seven
    with_stick do |stick|
      Light.brightness(7)
      assert_equal 7, stick.level
      [-1, 8, 3.5].each { |level| assert_raises(ArgumentError) { Light.brightness(level) } }
    end
  end

  def test_light_without_a_lightstick_does_nothing
    Light.stick = nil
    assert_nil Light.color(1, 2, 3)
    refute Light.attached?
  end

  def test_light_attached_asks_the_lightstick
    with_stick do |stick|
      assert Light.attached?
      stick.attached = false
      refute Light.attached?
    end
  end

  def test_light_refuses_a_bad_color
    [[256, 0, 0], [-1, 0, 0], [1.5, 0, 0], ["255", 0, 0]].each do |rgb|
      assert_raises(ArgumentError) { Light.color(*rgb) }
    end
    refute DeviceRequest.pending?
  end

  def test_touch_asks_whether_it_is_touched
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, true)
    assert Touch.touched?
    assert_equal [:touched], DeviceRequest.instance_variable_get(:@request)
  end

  def test_touch_wait_returns_once_touched
    DeviceRequest.instance_variable_set(:@done, 100)
    DeviceRequest.instance_variable_set(:@result, true)
    assert Touch.wait(seconds: 5)
  end

  def test_touch_wait_gives_up_after_the_seconds
    DeviceRequest.instance_variable_set(:@done, 1000)
    DeviceRequest.instance_variable_set(:@result, false)
    started = Machine.board_millis
    refute Touch.wait(seconds: 2)
    assert_in_delta 2000, Machine.board_millis - started, Touch::POLL_MS
  end

  def test_touch_wait_takes_1_to_60_seconds
    [0, 61, 1.5, nil].each { |s| assert_raises(ArgumentError) { Touch.wait(seconds: s) } }
    refute DeviceRequest.pending?
  end

  def test_tap_count_asks_the_loop_to_count
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, 3)
    assert_equal 3, Tap.count(seconds: 10, quiet_ms: 1000)
    assert_equal [:tap_count, 10, 1000], DeviceRequest.instance_variable_get(:@request)
  end

  # Taps at the given ms since the start, as the loop's Imu gives them.
  class TapImu
    attr_reader :clears

    def initialize(at)
      @at = at
      @clears = []
    end

    def clear_taps
      @clears << Machine.board_millis
    end

    def tapped?
      return false if @at.empty? || Machine.board_millis < @at[0]
      @at.shift
      true
    end
  end

  def test_the_loop_counts_taps_until_they_stop
    Machine.millis = 0
    imu = TapImu.new([500, 900, 1300])
    assert_equal 3, Tap.count_on(imu, 5, 1000)
    assert_equal 2300, Machine.board_millis
    # Before, so that earlier taps are not counted; after, so that these start no talk.
    assert_equal [0, 2300], imu.clears
  end

  def test_the_loop_gives_up_when_no_tap_comes
    Machine.millis = 0
    assert_equal 0, Tap.count_on(TapImu.new([]), 3, 1000)
    assert_equal 3000, Machine.board_millis
  end

  def test_the_loop_waits_for_the_quiet_even_past_the_seconds
    Machine.millis = 0
    assert_equal 2, Tap.count_on(TapImu.new([2500, 2900]), 3, 1500)
    assert_equal 4400, Machine.board_millis
  end

  def test_the_loop_stops_after_a_minute_of_taps
    Machine.millis = 0
    taps = []
    t = 100
    while t < 70_000
      taps << t
      t += 500
    end
    count = Tap.count_on(TapImu.new(taps), 60, 1000)
    assert_equal 60_000, Machine.board_millis
    assert_equal 120, count
  end

  def test_tap_count_refuses_bad_arguments
    assert_raises(ArgumentError) { Tap.count(seconds: 0) }
    assert_raises(ArgumentError) { Tap.count(quiet_ms: 100) }
    refute DeviceRequest.pending?
  end

  def test_ask_and_think_refuse_an_empty_text
    assert_raises(ArgumentError) { ask("") }
    assert_raises(ArgumentError) { think(nil) }
    refute DeviceRequest.pending?
  end

  def test_skill_accept_proposal_asks_the_loop_and_is_nil_when_it_could_not_hear
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, true)
    assert_equal true, Skill.accept_proposal("p1")
    assert_equal [:accept_proposal, "p1"], DeviceRequest.instance_variable_get(:@request)
    [false, nil].each_with_index do |result, i|
      DeviceRequest.instance_variable_set(:@done, 2 + i)
      DeviceRequest.instance_variable_set(:@result, result)
      assert_same result, Skill.accept_proposal("p1")
    end
  end

  def served(result)
    DeviceRequest.instance_variable_set(:@done, DeviceRequest.instance_variable_get(:@asked) + 1)
    DeviceRequest.instance_variable_set(:@result, result)
  end

  def test_web_search_gives_one_answer_or_the_fields_of_each_thing
    served([{ "answer" => "はれだよ" }])
    assert_equal "はれだよ", web_search("あしたの天気")
    assert_equal [:web_search, "あしたの天気", nil, 1, false], DeviceRequest.instance_variable_get(:@request)
    fields = { "quiz" => "問題文", "right" => "正しい答え" }
    found = [{ "quiz" => "なに？", "right" => "ぬい" }]
    served(found)
    assert_equal found, web_search("クイズ", fields, count: 3, no_repeat: true)
    assert_equal [:web_search, "クイズ", fields, 3, true], DeviceRequest.instance_variable_get(:@request)
    [nil, []].each do |nothing|
      served(nothing)
      assert_nil web_search("クイズ", fields)
    end
  end

  def test_web_search_refuses_what_the_server_does_not_take
    ok = { "a" => "あ" }
    assert_raises(ArgumentError) { web_search("") }
    assert_raises(ArgumentError) { web_search("あ" * 2001) }
    [0, 6, "2"].each { |count| assert_raises(ArgumentError) { web_search("あ", ok, count: count) } }
    assert_raises(ArgumentError) { web_search("あ", count: 2) }
    [{}, ["a"], { a: "あ" }, { "a" => nil }, { "a" => "" }, { "a" * 33 => "あ" }, { "a" => "あ" * 201 },
     (1..9).to_h { |i| [i.to_s, "あ"] }].each do |fields|
      assert_raises(ArgumentError) { web_search("あ", fields) }
    end
    refute DeviceRequest.pending?
  end

  def test_skill_accept_proposal_refuses_a_bad_id
    assert_raises(ArgumentError) { Skill.accept_proposal("") }
    assert_raises(ArgumentError) { Skill.accept_proposal("x" * 65) }
    refute DeviceRequest.pending?
  end

  def test_skill_answer_question_gives_the_answer_to_the_loop
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, true)
    assert_equal true, Skill.answer_question("q1", "ごもん")
    assert_equal [:answer_question, "q1", "ごもん"], DeviceRequest.instance_variable_get(:@request)
    DeviceRequest.instance_variable_set(:@done, 2)
    DeviceRequest.instance_variable_set(:@result, false)
    assert_equal false, Skill.answer_question("q1", nil)
    assert_equal [:answer_question, "q1", nil], DeviceRequest.instance_variable_get(:@request)
    assert_raises(ArgumentError) { Skill.answer_question("", "ごもん") }
  end

  def test_skill_delete_asks_the_loop_and_refuses_a_bad_name
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, true)
    assert_equal true, Skill.delete("ひかる")
    assert_equal [:delete_skill, "ひかる"], DeviceRequest.instance_variable_get(:@request)
    DeviceRequest.instance_variable_set(:@done, 2)
    DeviceRequest.instance_variable_set(:@result, nil)
    assert_equal false, Skill.delete("ひかる")
    assert_raises(ArgumentError) { Skill.delete("") }
    assert_raises(ArgumentError) { Skill.delete("あ" * 101) }
  end

  def test_listen_refuses_choices_the_server_does_not_take
    [[], ["ぐー", ""], [1, 2], "ぐー", Array.new(11, "ぐー")].each do |choices|
      assert_raises(ArgumentError) { listen(choices) }
    end
    refute DeviceRequest.pending?
  end

  def test_the_code_does_not_wait_forever_when_serving_fails
    request(:say, "やあ")
    assert_raises(RuntimeError) { DeviceRequest.serve { raise "no voice" } }
    refute DeviceRequest.pending?
    assert_nil DeviceRequest.instance_variable_get(:@result)
  end

  def test_listen_refuses_seconds_the_server_does_not_take
    [0, 61, nil, "8", 1.5].each do |seconds|
      assert_raises(ArgumentError) { listen(seconds: seconds) }
    end
    refute DeviceRequest.pending?
  end

  def test_another_task_cannot_take_the_lock_while_it_is_held
    lock = DeviceLock.new("test")
    holder = Task.allocate
    Task.current = holder
    assert_equal true, lock.try_lock
    Task.current = Task.allocate
    assert_equal false, lock.try_lock
    lock.unlock
    assert lock.owner.equal?(holder), "unlock by another task must not give it back"
    Task.current = holder
    lock.unlock
    Task.current = Task.allocate
    assert_equal true, lock.try_lock
  ensure
    Task.current = nil
  end

  def test_the_holder_may_take_the_lock_again
    lock = DeviceLock.new("test")
    assert_equal :inner, lock.synchronize { lock.synchronize { :inner } }
    assert_nil lock.owner
  end

  def test_unlock_in_an_ensure_gives_back_the_lock_taken_before_a_stop
    lock = DeviceLock.new("test")
    assert_raises(Interrupt) do
      begin
        lock.lock
        raise Interrupt
      ensure
        lock.unlock
      end
    end
    assert_nil lock.owner
    assert_equal true, lock.try_lock
  end

  def test_taking_and_giving_back_the_lock_hold_back_a_raise
    lock = DeviceLock.new("test")
    Task.__raise_mode = 0
    Task.raise_modes.clear
    lock.try_lock
    assert_equal [DeviceLock::RAISE_HELD, 0], Task.raise_modes
    Task.raise_modes.clear
    lock.unlock
    assert_equal [DeviceLock::RAISE_HELD, 0], Task.raise_modes
  ensure
    Task.__raise_mode = nil
    Task.raise_modes.clear
  end

  def test_free_gives_back_the_locks_of_terminated_tasks
    lock = DeviceLock.new("test")
    task = Task.allocate
    Task.current = task
    lock.send(:take, task)
    Task.current = nil
    assert_equal false, lock.try_lock
    DeviceLock.free([Task.allocate, task])
    assert_equal true, lock.try_lock
  ensure
    Task.current = nil
  end

  def test_cancel_forgets_the_request
    request(:chime)
    DeviceRequest.cancel
    refute DeviceRequest.pending?
  end
end

class MotionSensorTest < Minitest::Test
  # Reads gravity as the nui sitting does: on the sensor's -Y.
  class FakeImu
    attr_accessor :reading, :fallen

    def initialize
      @reading = [0, -1000, 0]
      @fallen = false
    end

    def fell?
      fallen = @fallen
      @fallen = false
      fallen
    end

    def acceleration
      @reading.dup
    end
  end

  def setup
    @imu = FakeImu.new
    MotionSensor.imu = @imu
    MotionSensor.stop
    Machine.millis = 0
  end

  def teardown
    MotionSensor.stop
  end

  def test_acceleration_is_on_the_body_axes
    assert_equal [0, 1000, 0], MotionSensor.acceleration
    assert_equal :head_up, MotionSensor.orientation
    @imu.reading = [0, 1000, 0]
    assert_equal :head_down, MotionSensor.orientation
  end

  def test_events_come_from_the_samples_while_started
    assert MotionSensor.start
    tracker = MotionSensor.instance_variable_get(:@tracker)
    feed = lambda do |ms|
      (ms / MotionSensor::SAMPLE_MS).times do
        MotionSensor.step(tracker)
        Machine.millis += MotionSensor::SAMPLE_MS
      end
    end
    feed.call(1000)
    @imu.reading = [0, 0, 1000]
    feed.call(1000)
    assert_equal [:face_up, 1000], MotionSensor.poll
    assert_nil MotionSensor.poll
    assert_equal :face_up, MotionSensor.orientation
  end

  def test_a_fall_from_before_the_start_is_dropped
    @imu.fallen = true
    MotionSensor.start
    tracker = MotionSensor.instance_variable_get(:@tracker)
    MotionSensor.step(tracker)
    assert_nil MotionSensor.poll
    @imu.fallen = true
    MotionSensor.step(tracker)
    assert_equal [:falling, Board::FALL_MS], MotionSensor.poll
  end

  def test_stop_drops_the_events_and_ends_the_sampling
    MotionSensor.start
    tracker = MotionSensor.instance_variable_get(:@tracker)
    MotionSensor.stop
    assert_nil MotionSensor.poll
    # The sampling task ends at once, as its tracker is gone.
    MotionSensor.sample(tracker)
  end

  def test_a_failed_read_ends_the_sampling_and_tells_the_code_once
    MotionSensor.start
    tracker = MotionSensor.instance_variable_get(:@tracker)
    @imu.stub(:acceleration, -> { raise IOError, "MMA8451Q read failed" }) { MotionSensor.sample(tracker) }
    error = assert_raises(RuntimeError) { MotionSensor.wait(seconds: 1) }
    assert_equal "MotionSensor stopped: MMA8451Q read failed", error.message
    assert_nil MotionSensor.poll
    assert_equal :head_up, MotionSensor.orientation
    MotionSensor.start
    refute_nil MotionSensor.instance_variable_get(:@tracker)
  end

  def test_wait_gives_up_after_the_seconds
    MotionSensor.start
    assert_nil MotionSensor.wait(seconds: 1)
    assert_raises(ArgumentError) { MotionSensor.wait(seconds: 0) }
  end

  def test_the_code_ending_stops_it
    MotionSensor.start
    Runner.instance_variable_set(:@sandbox, Object.new.tap { |o| def o.terminate; end })
    Runner.instance_variable_set(:@list_lock, DeviceLock.new("tasks test"))
    Runner.instance_variable_set(:@run_id, 1)
    Runner.instance_variable_set(:@tasks, [])
    Runner.finish
    assert_nil MotionSensor.instance_variable_get(:@tracker)
  end
end

class ToneListenerTest < Minitest::Test
  def setup
    PDMMic.tone_reset
    ToneListener.stop
    Machine.millis = 0
  end

  def test_freqs_are_watched_as_one_group
    assert ToneListener.start(freqs: [1000, 2000, 3000])
    assert_equal [:tone, [1000, 2000, 3000], [3], 24], PDMMic.tone_started
    PDMMic.tone_events = [[2, 125], [nil, 40]]
    assert_equal [2, 125], ToneListener.poll
    assert_equal [nil, 40], ToneListener.poll
    assert_nil ToneListener.poll
  end

  def test_tones_that_hardly_anyone_hears_are_watched_too
    tones = [18_500, 18_750, 19_000, 19_250, 19_500, 20_000]
    assert ToneListener.start(freqs: tones)
    assert_equal [:tone, tones, [6], 24], PDMMic.tone_started
  end

  def test_groups_give_an_index_in_each
    keys = [[697, 770, 852, 941], [1209, 1336, 1477, 1633]]
    ToneListener.start(freqs: keys, min_ms: 40)
    assert_equal [:tone, [697, 770, 852, 941, 1209, 1336, 1477, 1633], [4, 4], 40], PDMMic.tone_started
    # Row 2 and column 1, packed 5 bits a group.
    PDMMic.tone_events = [[2 | (1 << 5), 100]]
    assert_equal [[2, 1], 100], ToneListener.poll
  end

  def test_notes_are_heard_in_their_range
    ToneListener.start(notes: 48..96)
    assert_equal [:pitch, 48, 96, 60, 40], PDMMic.tone_started
    ToneListener.start(notes: 60...72, min_ms: 100, cents: 50)
    assert_equal [:pitch, 60, 71, 100, 50], PDMMic.tone_started
    PDMMic.tone_events = [[64, 300]]
    assert_equal [64, 300], ToneListener.poll
  end

  def test_current_is_the_run_that_still_goes_on
    assert_nil ToneListener.current
    ToneListener.start(notes: 48..72)
    assert_equal [nil, 0], ToneListener.current
    PDMMic.tone_current = [60, 7000]
    assert_equal [60, 7000], ToneListener.current
    ToneListener.start(freqs: [[697, 770], [1209, 1336]])
    PDMMic.tone_current = [1 | (1 << 5), 80]
    assert_equal [[1, 1], 80], ToneListener.current
    ToneListener.stop
    assert_nil ToneListener.current
  end

  def test_bad_arguments_raise
    [
      {},
      { freqs: [1000], notes: 48..60 },
      { freqs: [] },
      { freqs: [50] },
      { freqs: [20_001] },
      { freqs: [1000, 1000] },
      { freqs: [1000.0] },
      { freqs: (1..9).map { |i| i * 500 } },
      { freqs: [[1000], []] },
      { freqs: [[100], [200], [300], [400], [500]] },
      { freqs: [1000], min_ms: 5 },
      { notes: 30..60 },
      { notes: 60..110 },
      { notes: 60..60 },
      { notes: [60, 72] },
      { notes: 48..72, cents: 5 }
    ].each do |args|
      assert_raises(ArgumentError, args.inspect) { ToneListener.start(**args) }
    end
    assert_nil PDMMic.tone_started
  end

  def test_start_is_false_without_the_microphone
    PDMMic.tone_running = false
    refute ToneListener.start(freqs: [1000])
    PDMMic.tone_events = [[0, 100]]
    assert_nil ToneListener.poll
  end

  def test_wait_returns_the_next_event_or_nil
    ToneListener.start(notes: 48..72)
    PDMMic.tone_events = [[60, 200]]
    assert_equal [60, 200], ToneListener.wait(seconds: 1)
    assert_nil ToneListener.wait(seconds: 1)
    assert_operator Machine.millis, :>=, 1000
    assert_raises(ArgumentError) { ToneListener.wait(seconds: 0) }
  end

  def test_levels_are_in_db_or_hz_confidence_and_rms
    ToneListener.start(freqs: [1000, 2000])
    PDMMic.tone_levels = [123, -5]
    assert_equal [12.3, -0.5], ToneListener.levels
    ToneListener.start(notes: 48..72)
    PDMMic.tone_levels = [2616, 92, 480]
    assert_equal [261.6, 92, 480], ToneListener.levels
    ToneListener.stop
    assert_equal [], ToneListener.levels
  end

  def test_stop_stops_the_c_side
    ToneListener.start(freqs: [1000])
    ToneListener.stop
    assert_nil PDMMic.tone_started
    PDMMic.tone_events = [[0, 100]]
    assert_nil ToneListener.poll
  end
end

class ESPNowTest < Minitest::Test
  STICK = "02:00:00:00:00:02"
  OTHER = "02:00:00:00:00:03"
  KEY = "00112233445566778899aabbccddeeff"

  def setup
    ESPNow.reset
    Machine.millis = 0
  end

  def test_a_peer_sends_and_hears_only_its_own
    stick = ESPNow.add_peer(STICK, key: KEY)
    assert_equal({ STICK => KEY }, ESPNow.peers)
    assert_equal STICK, stick.mac
    assert stick.secure?
    assert_nil stick.rssi
    assert_equal true, stick.send("led red")
    assert_equal [[STICK, "led red"]], ESPNow.written
    ESPNow.inbox = [[OTHER, "hi", false, -70], [STICK, "ok", true, -48]]
    assert_equal "ok", stick.recv(seconds: 2)
    assert_equal(-48, stick.rssi)
    assert_equal 0, Machine.millis
    assert_nil stick.recv
    assert ESPNow.any?
    assert_equal [OTHER, "hi", false, -70], ESPNow.recv
    refute ESPNow.any?
    assert_equal({ STICK => [-48, 0], OTHER => [-70, 0] }, ESPNow.peers_table)
  end

  def test_send_tells_whether_it_arrived
    ESPNow.add_peer(STICK)
    ESPNow.result = -1
    assert_equal false, ESPNow.send(STICK, "a")
    # No result at all.
    ESPNow.result = 0
    assert_equal false, ESPNow.send(STICK, "a")
    assert_equal ESPNow::SEND_WAIT_MS, Machine.millis
    ESPNow.result = 1
    ESPNow.fail_sends = true
    assert_equal false, ESPNow.send(STICK, "a")
  end

  def test_a_send_waits_for_the_result_of_the_last_one
    ESPNow.add_peer(STICK)
    ESPNow.busy_until = 12
    assert_equal true, ESPNow.send(STICK, "a")
    assert_equal 15, Machine.millis
    assert_equal [[STICK, "a"]], ESPNow.written
    # Not for long, as the code asks whether it arrived.
    ESPNow.busy_until = 1000
    assert_equal false, ESPNow.send(STICK, "b")
    assert_equal 15 + ESPNow::SEND_WAIT_MS, Machine.millis
    # The nui's own voice is not to lose a line.
    assert ESPNow.post(STICK, "c")
    assert_equal [[STICK, "a"], [STICK, "c"]], ESPNow.written
  end

  def test_broadcast_needs_no_peer_but_the_others_do
    assert_equal true, ESPNow.send(ESPNow::BROADCAST, "hello")
    error = assert_raises(ESPNow::Error) { ESPNow.send(OTHER, "hello") }
    assert_match(/add_peer/, error.message)
    stick = ESPNow.add_peer(STICK)
    refute stick.secure?
    assert_equal true, stick.remove
    assert_raises(ESPNow::Error) { stick.send("hello") }
  end

  def test_bad_arguments_raise
    stick = ESPNow.add_peer(STICK, key: KEY)
    ["", nil, { "led" => "red" }, "a" * 1455].each do |data|
      assert_raises(ArgumentError) { stick.send(data) }
    end
    assert_equal true, stick.send("a" * 1454)
    [-1, 61, 0.5, nil].each { |s| assert_raises(ArgumentError) { ESPNow.recv(seconds: s) } }
    # A name that PEER_KEYS does not have must not send in the clear.
    assert_raises(ArgumentError) { ESPNow.add_peer(OTHER, key: nil) }
    assert_raises(ArgumentError) { ESPNow.add_peer(ESPNow::BROADCAST, key: KEY) }
    refute ESPNow.peers.key?(OTHER)
  end

  def test_recv_waits_for_as_long_as_asked
    assert_nil ESPNow.recv
    assert_equal 0, Machine.millis
    assert_nil ESPNow.recv(seconds: 2)
    assert_operator Machine.millis, :>=, 2000
    assert_operator Machine.millis, :<=, 2000 + ESPNow::RECV_POLL_MS
  end

  def test_too_many_keys_and_the_relay_board_raise
    ESPNow.start
    ESPNow.add_own_peer(OTHER, key: KEY)
    assert_raises(ESPNow::Error) { ESPNow.add_peer(OTHER) }
    6.times { |i| ESPNow.add_peer("02:00:00:00:01:0#{i}", key: KEY) }
    assert_raises(ESPNow::Error) { ESPNow.add_peer(STICK, key: KEY) }
  end

  def test_without_wifi_it_only_says_so
    ESPNow.radio = false
    refute ESPNow.active?
    assert_equal false, ESPNow.send(ESPNow::BROADCAST, "a")
    assert_nil ESPNow.recv
    refute ESPNow.any?
    assert_equal({}, ESPNow.peers_table)
    assert_raises(ESPNow::Error) { ESPNow.add_peer(STICK) }
    ESPNow.radio = true
    assert ESPNow.active?
  end
end

class SkillTest < Minitest::Test
  # Names a file for each skill it has.
  class FakeCache
    attr_reader :told

    def initialize(paths)
      @paths = paths
      @told = []
    end

    def path(name) = @paths[name]
    def ended(*args) = @told << args
  end

  def teardown
    Skill.cache = nil
    $skill_ran = nil
  end

  def test_runs_the_skill_that_the_nui_has
    Dir.mktmpdir do |dir|
      path = File.join(dir, "0123456789abcdef.mrb")
      # On CRuby, load runs Ruby source as it runs mrb on the device.
      File.write(path, "$skill_ran = (local = 1) + 1\n")
      Skill.cache = FakeCache.new({ "ひかる" => path })
      assert_nil Skill.run("ひかる")
      assert_equal 2, $skill_ran
    end
  end

  def test_a_skill_that_the_nui_does_not_have_is_a_name_error
    Skill.cache = FakeCache.new({})
    error = assert_raises(NameError) { Skill.run("ひかる") }
    assert_equal "#{Skill::MISSING} \"ひかる\"", error.message
    Skill.cache = nil
    assert_raises(NameError) { Skill.run("ひかる") }
  end

  # Makes skills from Ruby source, by their names.
  def with_skills(sources)
    Dir.mktmpdir do |dir|
      paths = {}
      sources.each do |name, source|
        paths[name] = File.join(dir, "#{paths.size}.mrb")
        File.write(paths[name], source)
      end
      Skill.cache = FakeCache.new(paths)
      yield
    end
  end

  def test_a_skill_reads_the_arguments_that_it_was_run_with
    with_skills("しらべる" => "$skill_ran = Skill.args\n") do
      Skill.run("しらべる", method: "String#sub", count: 3)
      assert_equal({ method: "String#sub", count: 3 }, $skill_ran)
      # Those of a call are gone in the next.
      Skill.run("しらべる")
      assert_equal({}, $skill_ran)
    end
    assert_equal({}, Skill.args)
  end

  def test_a_skill_has_its_arguments_back_after_it_ran_another
    with_skills(
      "そと" => "$skill_ran = [Skill.args]\nSkill.run(\"なか\", n: 2)\n$skill_ran << Skill.args\nSkill.run(\"なか\")\n$skill_ran << Skill.args\n",
      "なか" => "$skill_ran << Skill.args\n",
    ) do
      Skill.run("そと", n: 1)
    end
    assert_equal [{ n: 1 }, { n: 2 }, { n: 1 }, {}, { n: 1 }], $skill_ran
  end

  def test_the_arguments_are_gone_after_an_error_in_the_skill
    with_skills("こわれる" => "raise ArgumentError, 'in the skill'\n") do
      assert_raises(ArgumentError) { Skill.run("こわれる", n: 1) }
      assert_equal({}, Skill.args)
    end
  end

  def test_tells_the_cache_how_the_skill_went
    with_skills(
      "ひかる" => "1\n",
      "こわれる" => "raise ArgumentError, 'in the skill'\n",
      "とまる" => "raise Runner::Stop, 'the code was stopped'\n",
    ) do
      told = Skill.instance_variable_get(:@cache).told
      Skill.run(:"ひかる")
      assert_equal [["ひかる"]], told
      error = assert_raises(ArgumentError) { Skill.run("こわれる") }
      assert_equal ["こわれる", "in the skill (ArgumentError)"], told.last
      assert_same error, Task.current.__nui_skill_error
      # The loop knows why it stopped the code.
      assert_raises(Runner::Stop) { Skill.run("とまる") }
      assert_equal 2, told.size
      assert_same error, Task.current.__nui_skill_error
    end
  end

  def test_an_error_in_the_skill_goes_up_to_the_code
    Dir.mktmpdir do |dir|
      path = File.join(dir, "0123456789abcdef.mrb")
      File.write(path, "raise ArgumentError, 'in the skill'\n")
      Skill.cache = FakeCache.new({ "ひかる" => path })
      assert_raises(ArgumentError) { Skill.run("ひかる") }
    end
  end
end
