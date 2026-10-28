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
  def ask(*request)
    DeviceRequest.instance_variable_set(:@request, request)
    DeviceRequest.instance_variable_set(:@asked, DeviceRequest.instance_variable_get(:@asked) + 1)
  end

  def test_the_loop_gets_the_request_and_the_code_gets_the_result
    ask(:listen, ["ぐー", "ちょき"], 8)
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
    assert_equal [:listen, ["ぐー"], 8], DeviceRequest.instance_variable_get(:@request)
  end

  def test_listen_refuses_choices_the_server_does_not_take
    [[], ["ぐー", ""], [1, 2], "ぐー", Array.new(11, "ぐー")].each do |choices|
      assert_raises(ArgumentError) { listen(choices) }
    end
    refute DeviceRequest.pending?
  end

  def test_the_code_does_not_wait_forever_when_serving_fails
    ask(:say, "やあ")
    assert_raises(RuntimeError) { DeviceRequest.serve { raise "no voice" } }
    refute DeviceRequest.pending?
    assert_nil DeviceRequest.instance_variable_get(:@result)
  end

  def test_an_exception_as_the_result_is_raised_in_the_code
    DeviceRequest.instance_variable_set(:@done, 1)
    DeviceRequest.instance_variable_set(:@result, RuntimeError.new("E105 unknown kana"))
    assert_raises(RuntimeError) { say("漢字") }
  end

  def test_listen_refuses_seconds_the_server_does_not_take
    [0, 61, nil, "8", 1.5].each do |seconds|
      assert_raises(ArgumentError) { listen(seconds: seconds) }
    end
    refute DeviceRequest.pending?
  end

  def test_cancel_forgets_the_request
    ask(:chime)
    DeviceRequest.cancel
    refute DeviceRequest.pending?
  end
end
