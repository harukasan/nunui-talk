# Checks that a code run by Runner can start tasks of its own: they run next to
# the code, a failure in one fails the code, and stopping the code stops them
# with their ensure clauses run and their locks given back.
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/task.mrb"
# Each line starts with ok or NG.
require "machine"
require "nui/board"
require "nui/device"
require "nui/runner"

def check(label, ok)
  puts "task: #{ok ? 'ok' : 'NG'} #{label}"
end

# Polls Runner as the conversation loop does, for up to ms. Returns the error.
def run_for(ms)
  started = Machine.board_millis
  while Machine.board_millis - started < ms
    error = Runner.poll
    return error if error
    return nil unless Runner.running?
    sleep_ms(20)
  end
  nil
end

$ticks = 0
$ensured = false

# 1. A task runs next to the code, and ends when the code ends.
Runner.start(<<~CODE, 5)
  $child = Task.new do
    loop do
      $ticks += 1
      sleep_ms(50)
    end
  end
  sleep_ms(600)
CODE
error = run_for(2000)
check("the code ended without an error (#{error.inspect})", error.nil? && !Runner.running?)
check("the task ran next to the code (#{$ticks} ticks, about 12)", $ticks >= 8)
ticks = $ticks
sleep_ms(200)
check("the task ended with the code (#{$child.status})", $ticks == ticks && $child.status == :DORMANT)

# 2. A task that raises fails the code.
Runner.start(<<~CODE, 5)
  Task.new { sleep_ms(100); raise "boom" }
  sleep_ms(3000)
CODE
error = run_for(2000)
check("the task's error failed the code (#{error.inspect})", error == "boom (RuntimeError) in a task of the code")

# 3. Stopping the code runs the tasks' ensure and gives back the lock.
Runner.start(<<~CODE, 30)
  $child = Task.new do
    Light::LOCK.synchronize do
      begin
        sleep_ms(10_000)
      ensure
        $ensured = true
      end
    end
  end
  sleep_ms(10_000)
CODE
run_for(300)
check("the task holds the light lock", Light::LOCK.owner.equal?($child))
Runner.stop
check("the task's ensure ran", $ensured)
check("the lock was given back", Light::LOCK.owner.nil?)
check("the task ended (#{$child.status})", $child.status == :DORMANT)

# 4. Up to MAX_TASKS tasks at once.
Runner.start(<<~CODE, 5)
  #{Runner::MAX_TASKS + 1}.times { Task.new { sleep_ms(5000) } }
CODE
error = run_for(1000)
check("the task after #{Runner::MAX_TASKS} raised (#{error.inspect})", error.to_s.include?("up to #{Runner::MAX_TASKS} tasks"))
Runner.stop

# 5. Two tasks of the code take turns at the request lock.
order = []
$order = order
Runner.start(<<~CODE, 5)
  a = Task.new { DeviceRequest::LOCK.synchronize { $order << :a1; sleep_ms(200); $order << :a2 } }
  sleep_ms(20)
  DeviceRequest::LOCK.synchronize { $order << :main }
  a.join
CODE
error = run_for(2000)
check("the second waited for the first (#{order.inspect}, #{error.inspect})", order == [:a1, :a2, :main])

# 6. terminate on a task of the code runs its ensure, as the light blinks.
$ensured = false
$after = nil
$took = nil
Runner.start(<<~CODE, 10)
  $blink = Task.new do
    begin
      loop do
        Light::LOCK.synchronize { sleep_ms(30) }
        sleep_ms(10)
      end
    ensure
      $ensured = true
    end
  end
  sleep_ms(300)
  started = Machine.board_millis
  $blink.terminate
  $took = Machine.board_millis - started
  $after = Light::LOCK.owner.nil?
CODE
error = run_for(2000)
check("terminate ran the task's ensure (#{error.inspect}, took #{$took.inspect}ms, still running: #{Runner.running?})", $ensured)
check("terminate gave back the lock (#{$after.inspect}, the task #{$blink&.status}, owner #{Light::LOCK.owner.inspect})", $after == true)
Runner.stop
