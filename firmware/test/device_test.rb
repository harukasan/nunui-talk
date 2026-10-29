require_relative "test_helper"
load File.join(APP, "nui/device.rb")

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
    assert_equal [:listen, ["ぐー"], 8, nil, nil], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_asks_for_a_number_or_a_word
    DeviceRequest.instance_variable_set(:@done, 2)
    listen(number: true)
    assert_equal [:listen, nil, 8, "number", nil], DeviceRequest.instance_variable_get(:@request)
    listen(word: true, seconds: 10, start: "り")
    assert_equal [:listen, nil, 10, "word", "り"], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_takes_one_mode
    assert_raises(ArgumentError) { listen(["ぐー"], number: true) }
    assert_raises(ArgumentError) { listen(number: true, word: true) }
    assert_raises(ArgumentError) { listen(start: "り") }
    assert_raises(ArgumentError) { listen(word: true, start: "りん") }
    refute DeviceRequest.pending?
  end

  def test_light_asks_for_the_color
    DeviceRequest.instance_variable_set(:@done, 2)
    Light.color(255, 0, 128)
    assert_equal [:light, [255, 0, 128]], DeviceRequest.instance_variable_get(:@request)
    Light.off
    assert_equal [:light, [0, 0, 0]], DeviceRequest.instance_variable_get(:@request)
  end

  def test_light_brightness_is_zero_to_seven
    DeviceRequest.instance_variable_set(:@done, 1)
    Light.brightness(7)
    assert_equal [:light_level, 7], DeviceRequest.instance_variable_get(:@request)
    [-1, 8, 3.5].each { |level| assert_raises(ArgumentError) { Light.brightness(level) } }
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

  def test_ask_and_think_refuse_an_empty_text
    assert_raises(ArgumentError) { ask("") }
    assert_raises(ArgumentError) { think(nil) }
    refute DeviceRequest.pending?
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

  def test_cancel_forgets_the_request
    request(:chime)
    DeviceRequest.cancel
    refute DeviceRequest.pending?
  end
end
