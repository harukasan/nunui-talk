require "nui/runner" # Task.new below asks Runner whether the caller is a code
require "nui/motion"

# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.

# A lock that one task holds at a time, for each thing that the code's tasks
# share (the lightstick, the requests to the loop). The others wait in line,
# so that one thing being busy does not hold up the rest: a task may set the
# light while another waits for say. The task that holds it may take it again.
# Taking it is one pop from a queue, which no task switch can split.
class DeviceLock
  # Every lock, so that Runner can give back the ones held by a task that it
  # had to terminate (terminate skips ensure).
  ALL = []

  def initialize(name)
    @name = name
    @tokens = Task::Queue.new
    @tokens.push(true)
    @owner = nil
    ALL << self
  end

  attr_reader :name, :owner

  # Waits for the lock, runs the block, and gives the lock back.
  def synchronize
    return yield if held?
    begin
      lock
      yield
    ensure
      unlock
    end
  end

  # Whether the current task holds the lock.
  def held?
    @owner.equal?(Task.current)
  end

  # Waits for the lock, without a block for paths that run often (blocks are
  # slow in mruby). Call it inside begin, with unlock in the ensure, so that a
  # Runner::Stop raised while it waits or just after it took the lock still
  # gives the lock back. A task that holds it already must not call it.
  def lock
    me = Task.current
    sleep_ms(WAIT_MS) until take(me)
    nil
  end

  # Takes the lock only if it is free, for the conversation loop, which must
  # not wait. Returns whether it took it. Call unlock in an ensure as for lock.
  def try_lock
    take(Task.current)
  end

  # Gives the lock back if the current task holds it, and does nothing else,
  # so that an ensure may call it whether or not lock got as far as taking it.
  def unlock
    give_back if held?
    nil
  end

  # Gives back the locks that one of the tasks holds.
  def self.free(tasks)
    i = 0
    while i < ALL.size
      lock = ALL[i]
      owner = lock.owner
      j = 0
      while owner && j < tasks.size
        if tasks[j].equal?(owner)
          lock.give_back
          break
        end
        j += 1
      end
      i += 1
    end
  end

  # How often a task that waits looks again. Waiting with a blocking pop
  # would not need it, but it raises outside a task (as in the shell).
  WAIT_MS = 5

  # Forgets the owner and puts the token back as one step, as take does.
  def give_back
    mode = Task.__raise_mode
    Task.__raise_mode = RAISE_HELD if mode
    begin
      @owner = nil
      @tokens.push(true)
    ensure
      Task.__raise_mode = mode if mode
    end
    nil
  end

  private

  # Takes the token and records the owner as one step: a Task#raise (as
  # Runner::Stop) that comes in between waits until both are done, else the
  # token would be gone with no owner, and no task could take the lock again.
  def take(me)
    mode = Task.__raise_mode
    Task.__raise_mode = RAISE_HELD if mode
    begin
      @tokens.pop(true)
      @owner = me
      true
    rescue Task::Error
      false
    ensure
      Task.__raise_mode = mode if mode
    end
  end

  # mruby-task's MRB_TASK_RAISE_NEVER: a Task#raise is held until the mode
  # changes back.
  RAISE_HELD = 2
end

# What the code asks the conversation loop to do. The code runs in its own task
# next to the conversation, and the ATMC071's UART, the microphone and the
# server belong to the loop, so the code only asks and waits, and the loop does
# it with serve. One request at a time: the code's tasks take LOCK in turn, so
# that say in one task waits while another listens. Each variable has one
# writer, so a task switch cannot lose a request.
module DeviceRequest
  LOCK = DeviceLock.new("request")
  @asked = 0     # written by the code's task
  @asked_at = 0  # written by the code's task
  @request = nil # written by the code's task
  @done = 0      # written by the conversation loop
  @result = nil  # written by the conversation loop

  # Waits until the loop has done it, and returns the result.
  def self.call(*request)
    LOCK.synchronize do
      @request = request
      @asked_at = Machine.board_millis
      @asked += 1
      target = @asked
      while @done < target
        sleep_ms(10)
      end
      @result
    end
  end

  # When the code asked, to leave out its wait from the code's time limit,
  # also while the nui was talking before it could serve the request.
  def self.asked_at
    @asked_at
  end

  def self.pending?
    @done < @asked
  end

  # Yields the request, and passes the result to the code, also when it raises.
  def self.serve
    number = @asked
    result = nil
    begin
      result = yield(*@request)
    ensure
      @result = result
      @done = number
    end
  end

  # Forgets the request of a stopped code.
  def self.cancel
    @done = @asked
  end
end

# The ATMC071's chime. Only #0 is given to the generated code, so that the
# chimes the nui uses as signals (START_CHIME in app.rb) keep their meaning.
class Chime
  NUMBER = 0

  # Waits until the chime has been played.
  def self.ring
    DeviceRequest.call(:chime)
    nil
  end

  # Rings again and again until a tap on the head, for up to `seconds`.
  # Whether it was tapped.
  def self.ring_until_tap(seconds: 60)
    raise ArgumentError, "Chime.ring_until_tap takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    DeviceRequest.call(:ring_until_tap, seconds) == true
  end
end

# The timers. The conversation loop keeps them and rings them (tend_timers in
# app.rb), so they go on after the code that started them has ended or been
# replaced, and several run at once. They are lost when the nui restarts.
# The code's tasks change the list themselves, under LOCK, so that a timer
# starts at once even while the loop is busy. The list is replaced and never
# changed in place, so reading it needs no lock.
module Timer
  LOCK = DeviceLock.new("timer")
  # As many as listen takes as choices, to ask which one to cancel.
  MAX = 10
  MAX_SECONDS = 24 * 60 * 60
  MAX_NAME = 30

  @timers = [] # [id, name, when it is due in board_millis], as they were started
  @next_id = 1
  @mark = 1

  # Starts a timer. The name is kana, which the nui says when the time is up.
  def self.start(seconds, name)
    unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= MAX_SECONDS
      raise ArgumentError, "Timer.start takes 1 to #{MAX_SECONDS} seconds: #{seconds.inspect}"
    end
    raise ArgumentError, "Timer.start takes a name of 1 to #{MAX_NAME} kana: #{name.inspect}" unless kana?(name)
    due = Machine.board_millis + seconds * 1000
    begin
      LOCK.lock
      raise RuntimeError, "the nui keeps up to #{MAX} timers" if @timers.size >= MAX
      id = @next_id
      @next_id = id + 1
      @timers = @timers + [[id, name, due]]
    ensure
      LOCK.unlock
    end
    nil
  end

  # [name, seconds left] of each timer, as they were started.
  def self.list
    timers = @timers
    now = Machine.board_millis
    left = []
    i = 0
    while i < timers.size
      ms = timers[i][2] - now
      left << [timers[i][1], ms > 0 ? (ms + 999) / 1000 : 0]
      i += 1
    end
    left
  end

  # Cancels the timers of that name, or all of them without one. How many.
  def self.cancel(name = nil)
    begin
      LOCK.lock
      kept = []
      i = 0
      while name && i < @timers.size
        kept << @timers[i] unless @timers[i][1] == name
        i += 1
      end
      count = @timers.size - kept.size
      @timers = kept
    ensure
      LOCK.unlock
    end
    count
  end

  # For the loop: takes the timers whose time is up off the list. Their names,
  # or nil for none. Runs on every turn of the loop, so it does not wait for
  # the lock, and looks again on the next turn.
  def self.take_due
    return nil if @timers.empty?
    names = nil
    begin
      return nil unless LOCK.try_lock
      now = Machine.board_millis
      kept = []
      i = 0
      while i < @timers.size
        timer = @timers[i]
        if timer[2] <= now
          names ||= []
          names << timer[1]
        else
          kept << timer
        end
        i += 1
      end
      @timers = kept if names
    ensure
      LOCK.unlock
    end
    names
  end

  # For the loop: remembers the timers so far, before a code starts.
  def self.mark
    @mark = @next_id
  end

  # For the loop: drops the timers started since mark. The code that started
  # them failed, and the fixed code starts them again.
  def self.rollback
    begin
      LOCK.lock
      kept = []
      i = 0
      while i < @timers.size
        kept << @timers[i] if @timers[i][0] < @mark
        i += 1
      end
      @timers = kept
    ensure
      LOCK.unlock
    end
    nil
  end

  # Whether the chip can read the name. A kanji would only fail when the time
  # is up, and raising in start has the code fixed.
  def self.kana?(name)
    return false unless name.is_a?(String) && !name.empty? && name.size <= MAX_NAME
    chars = name.chars
    i = 0
    while i < chars.size
      code = chars[i].ord
      kana = code >= 0x3041 && code <= 0x30FC && code != 0x30FB
      digit = code >= 0x30 && code <= 0x39
      return false unless kana || digit || chars[i] == "/"
      i += 1
    end
    true
  end
end

# The lightstick in the hand (LINE_R). Without one, it does nothing.
# The color stays after the code ends, as a code that sets it ends at once.
# The code's task sets it itself, under LOCK, so that it changes at once even
# while the loop speaks or listens for another task (blinking while it talks).
# The loop takes LOCK too, to look after the lightstick and the touch pad
# that share the hand.
module Light
  LOCK = DeviceLock.new("light")

  # The Lightstick, set by the app. nil without one, as in the shell.
  def self.stick=(stick)
    @stick = stick
  end

  # Lights it in the color, each of r, g and b 0 to 255.
  def self.color(r, g, b)
    unless byte?(r) && byte?(g) && byte?(b)
      raise ArgumentError, "Light.color takes 0 to 255: #{[r, g, b].inspect}"
    end
    show([r, g, b], nil)
  end

  def self.off
    show([0, 0, 0], nil)
  end

  # How bright, 0 (off) to 7 (bright). The color keeps its hue at each level.
  def self.brightness(level)
    raise ArgumentError, "Light.brightness takes 0 to 7: #{level.inspect}" unless level.is_a?(Integer) && level >= 0 && level <= 7
    show(nil, level)
  end

  # Whether a lightstick is in the hand.
  def self.attached?
    stick = @stick
    !stick.nil? && stick.on?
  end

  def self.byte?(v)
    v.is_a?(Integer) && v >= 0 && v <= 255
  end

  # Changes the lightstick and shows the change at once. Without blocks, as a
  # code may call it many times a second to blink.
  def self.show(rgb, level)
    stick = @stick
    return nil unless stick
    return change(stick, rgb, level) if LOCK.held?
    begin
      LOCK.lock
      change(stick, rgb, level)
    ensure
      LOCK.unlock
    end
  end

  def self.change(stick, rgb, level)
    stick.color = rgb if rgb
    stick.level = level if level
    stick.poll
    nil
  end
end

# The pad on the hand (LINE_R). It shares the hand with the lightstick, so with
# a lightstick it is never touched.
module Touch
  POLL_MS = 50

  # Whether a hand is on the pad now.
  def self.touched?
    DeviceRequest.call(:touched) == true
  end

  # Waits until the pad is touched, for up to `seconds`. Whether it was.
  def self.wait(seconds: 10)
    raise ArgumentError, "Touch.wait takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    started = Machine.board_millis
    while Machine.board_millis - started < seconds * 1000
      return true if touched?
      sleep_ms(POLL_MS)
    end
    false
  end
end

# The accelerometer in the head. Reads go to it directly: each is one I2C
# transfer, which no task switch splits, so they need no lock.
module MotionSensor
  # Taken while started, by a task of its own that is not the code's.
  SAMPLE_MS = 20
  WAIT_MS = 20

  def self.imu=(imu)
    @imu = imu
  end

  # [x, y, z] in mg on the body's axes: x right, y up, z front.
  def self.acceleration
    raise RuntimeError, "the nui has no accelerometer" unless @imu
    body(@imu.acceleration)
  end

  # Which side of the body is up, as MotionTracker::FACINGS names it.
  def self.orientation
    tracker = @tracker
    return tracker.facing if tracker && tracker.facing
    a = acceleration
    MotionTracker.facing_of(a[0], a[1], a[2])
  end

  # Starts keeping events. Again while started, it keeps the events so far.
  def self.start
    raise RuntimeError, "the nui has no accelerometer" unless @imu
    return true if @tracker
    @failure = nil
    @imu.fell? # drops a fall from before
    tracker = MotionTracker.new
    @tracker = tracker
    Task.__nui_new { MotionSensor.sample(tracker) }
    true
  end

  # The next event, [kind, ms], or nil. Raises once if the sampling has failed;
  # start starts it again.
  def self.poll
    tracker = @tracker
    return tracker.next_event if tracker
    failure = @failure
    return nil unless failure
    @failure = nil
    raise RuntimeError, "MotionSensor stopped: #{failure}"
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "MotionSensor.wait takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    started = Machine.board_millis
    while Machine.board_millis - started < seconds * 1000
      event = poll
      return event if event
      sleep_ms(WAIT_MS)
    end
    nil
  end

  # Stops keeping events. Runner calls it when the code ends. The sampling
  # task sees that its tracker is gone and ends by itself.
  def self.stop
    @tracker = nil
    @failure = nil
    nil
  end

  # The sampling task: until stopped or started again, or the accelerometer
  # fails.
  def self.sample(tracker)
    while @tracker.equal?(tracker)
      step(tracker)
      sleep_ms(SAMPLE_MS)
    end
  rescue => e
    return unless @tracker.equal?(tracker)
    @failure = e.message
    @tracker = nil
  end

  def self.step(tracker)
    a = body(@imu.acceleration)
    tracker.feed(Machine.board_millis, a[0], a[1], a[2], @imu.fell?)
  end

  # Board::IMU_AXES tells, for each body axis, the sensor's axis and sign.
  def self.body(raw)
    axes = Board::IMU_AXES
    [raw[axes[0][0]] * axes[0][1], raw[axes[1][0]] * axes[1][1], raw[axes[2][0]] * axes[2][1]]
  end
end

# Taps on the head, counted by the loop, which watches them anyway.
module Tap
  def self.count(seconds: 5, quiet_ms: 1500)
    raise ArgumentError, "Tap.count takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    raise ArgumentError, "Tap.count takes quiet_ms of 300 to 5000: #{quiet_ms.inspect}" unless quiet_ms.is_a?(Integer) && quiet_ms >= 300 && quiet_ms <= 5000
    DeviceRequest.call(:tap_count, seconds, quiet_ms).to_i
  end

  # count looks for a tap this often, and ends after this long even while the
  # taps go on.
  POLL_MS = 10
  MAX_MS = 60_000

  # The loop's side of count: counts the taps until quiet_ms pass after the
  # last, or for `seconds` while none came. Taps from before are not counted,
  # and the ones counted start no talk.
  def self.count_on(imu, seconds, quiet_ms)
    imu.clear_taps
    count = 0
    started = Machine.board_millis
    last = nil
    while true
      now = Machine.board_millis
      break if last.nil? && now - started >= seconds * 1000
      break if last && now - last >= quiet_ms
      break if now - started >= MAX_MS
      if imu.tapped?
        count += 1
        last = now
      end
      sleep_ms(POLL_MS)
    end
    imu.clear_taps
    count
  end
end

# Listens to the microphone for tones or the pitch of notes, and keeps what
# it heard as events: [value, ms], a value that lasted ms. The work is done
# in C (PDMMic.tone_*), beside the microphone's reader, so that nothing here
# has to keep up with the samples.
module ToneListener
  WAIT_MS = 20
  # Above 7000 the microphone is read at 48kHz while it listens
  # (tone_listener.c). The wake word and the talk go on at 16kHz.
  MAX_HZ = 20_000
  LOWEST_NOTE = 36
  HIGHEST_NOTE = 108
  # Of PDMMic.tone_start's packed values (TONE_GROUP_BITS in tone_core.h).
  GROUP_BITS = 5
  GROUP_MASK = 31

  # Either freqs: to watch, or notes: to hear. freqs is 1 to 8 Integers in Hz,
  # or for tones that sound together, an Array of groups of them (16 in all,
  # 4 groups at most), and then each value is an Array of the index in each
  # group. notes is a Range of MIDI numbers in 36..108, and each value is the
  # MIDI number heard. A value lasts min_ms or more; shorter changes join the
  # run around them. Stops what it listened for before. false if the
  # microphone is not running.
  def self.start(freqs: nil, notes: nil, min_ms: nil, cents: 40)
    raise ArgumentError, "ToneListener.start takes either freqs: or notes:" if freqs.nil? == notes.nil?
    if freqs
      min_ms ||= 24
      check_min_ms(min_ms)
      groups = groups_of(freqs)
      flat = []
      sizes = []
      g = 0
      while g < groups.size
        group = groups[g]
        i = 0
        while i < group.size
          flat << group[i]
          i += 1
        end
        sizes << group.size
        g += 1
      end
      @groups = freqs[0].is_a?(Array) ? sizes.size : 0
      @mode = :freqs
      started = PDMMic.tone_start(flat, sizes, min_ms)
    else
      min_ms ||= 60
      check_min_ms(min_ms)
      lo, hi = note_range(notes)
      raise ArgumentError, "ToneListener.start takes cents: of 10 to 50: #{cents.inspect}" unless cents.is_a?(Integer) && cents >= 10 && cents <= 50
      @groups = 0
      @mode = :notes
      started = PDMMic.pitch_start(lo, hi, min_ms, cents)
    end
    @mode = nil unless started
    started
  end

  # The next event, [value, ms], or nil. value is nil for a run where nothing
  # was heard.
  def self.poll
    return nil unless @mode
    event = PDMMic.tone_poll
    return nil unless event
    value = event[0]
    groups = @groups
    if value && groups > 0
      indices = []
      g = 0
      while g < groups
        indices << ((value >> (GROUP_BITS * g)) & GROUP_MASK)
        g += 1
      end
      value = indices
    end
    [value, event[1]]
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "ToneListener.wait takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    started = Machine.board_millis
    while Machine.board_millis - started < seconds * 1000
      event = poll
      return event if event
      sleep_ms(WAIT_MS)
    end
    nil
  end

  # For looking into what it hears. Watching freqs: how many dB each stands
  # above the noise, in the order of freqs. Hearing notes: [Hz, confidence of
  # 0 to 100, RMS of the 16-bit samples] of the last window. [] when stopped.
  def self.levels
    tenths = PDMMic.tone_levels
    return [] unless @mode
    if @mode == :notes
      return [] if tenths.size < 3
      return [tenths[0] / 10.0, tenths[1], tenths[2]]
    end
    levels = []
    i = 0
    while i < tenths.size
      levels << tenths[i] / 10.0
      i += 1
    end
    levels
  end

  # [events dropped from the full queue, samples lost, longest µs one window
  # took], since the start. For bringup.
  def self.stats
    PDMMic.tone_stats
  end

  # Runner calls it when the code ends.
  def self.stop
    @mode = nil
    PDMMic.tone_stop
    nil
  end

  def self.check_min_ms(min_ms)
    raise ArgumentError, "ToneListener.start takes min_ms: of 8 to 2000: #{min_ms.inspect}" unless min_ms.is_a?(Integer) && min_ms >= 8 && min_ms <= 2000
  end

  # The frequencies as groups, checked.
  def self.groups_of(freqs)
    bad = "ToneListener.start takes freqs: as 1 to 8 Integers of 100 to #{MAX_HZ}Hz, or groups of them (16 in all, 4 groups): #{freqs.inspect}"
    raise ArgumentError, bad unless freqs.is_a?(Array) && !freqs.empty?
    grouped = freqs[0].is_a?(Array)
    groups = grouped ? freqs : [freqs]
    raise ArgumentError, bad if groups.size > 4 || (!grouped && freqs.size > 8)
    seen = []
    g = 0
    while g < groups.size
      group = groups[g]
      raise ArgumentError, bad unless group.is_a?(Array) && !group.empty?
      i = 0
      while i < group.size
        f = group[i]
        raise ArgumentError, bad unless f.is_a?(Integer) && f >= 100 && f <= MAX_HZ && !seen.include?(f)
        seen << f
        i += 1
      end
      g += 1
    end
    raise ArgumentError, bad if seen.size > 16
    groups
  end

  def self.note_range(notes)
    bad = "ToneListener.start takes notes: as a Range in #{LOWEST_NOTE}..#{HIGHEST_NOTE}: #{notes.inspect}"
    raise ArgumentError, bad unless notes.is_a?(Range) && notes.first.is_a?(Integer) && notes.last.is_a?(Integer)
    lo = notes.first
    hi = notes.exclude_end? ? notes.last - 1 : notes.last
    raise ArgumentError, bad unless lo >= LOWEST_NOTE && hi <= HIGHEST_NOTE && lo < hi
    [lo, hi]
  end
end

# Says the kana, and waits until it has been said.
def say(kana)
  DeviceRequest.call(:say, kana.to_s)
  nil
end

# Rings the start chime and hears what the speaker says, until they stop or
# for `seconds`. Returns one of the choices, with number: true the Integer that
# was said, with word: true the word that was answered in hiragana, or else
# what was heard. nil if nothing was heard. A tap on the head ends it there.
# start: with word: true is the kana the word should start with (しりとり), so
# that the server reads a word misheard at its start (いんご) as りんご.
# The server takes 1 to 10 words as choices, and seconds is 1 to 60. Bad
# arguments raise here, so that the code is fixed through /v1/fix instead of
# never hearing a choice.
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil)
  unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    raise ArgumentError, "listen takes 1 to 60 seconds: #{seconds.inspect}"
  end
  if choices
    ok = choices.is_a?(Array) && !choices.empty? && choices.size <= 10
    choices.each { |c| ok = false unless c.is_a?(String) && !c.empty? } if ok
    raise ArgumentError, "listen takes 1 to 10 words as choices: #{choices.inspect}" unless ok
  end
  modes = 0
  modes += 1 if choices
  modes += 1 if number
  modes += 1 if word
  raise ArgumentError, "listen takes only one of choices, number: and word:" if modes > 1
  if start && !(word && start.is_a?(String) && start.size == 1)
    raise ArgumentError, "listen takes start: as one kana, with word: true: #{start.inspect}"
  end
  mode = number ? "number" : (word ? "word" : nil)
  DeviceRequest.call(:listen, choices, seconds, mode, start)
end

# Asks the LLM a short question, and returns its answer in hiragana, or nil.
# It takes 1 to 3 seconds.
def ask(question)
  question = question.to_s
  raise ArgumentError, "ask takes a question of 1 to 2000 characters" if question.empty? || question.size > 2000
  DeviceRequest.call(:ask, question)
end

# Ends this code, and the nui replies to the text as if the speaker had said
# it, with new speech and code. For what the code heard, such as the answer
# to a question it asked.
def think(text)
  text = text.to_s
  raise ArgumentError, "think takes a text of 1 to 2000 characters" if text.empty? || text.size > 2000
  DeviceRequest.call(:think, text)
  # The loop stops this code and replies.
  while true
    sleep_ms(1000)
  end
end

# Tasks that the code starts with Task.new are the code's: Runner counts them,
# and stops them when the code ends. Tasks started by anything else are left
# alone. terminate on one of the code's tasks stops it as Runner does, so that
# its ensure clauses run and a lock it holds is given back.
class Task
  alias_method :__nui_terminate, :terminate

  def terminate
    return __nui_terminate if equal?(Task.current) || !Runner.code_task?(self)
    Runner.stop_tasks_of_code([self])
    self
  end

  class << self
    alias_method :__nui_new, :new

    # The new task records itself as the code's before it runs the block, as
    # it may run before Task.new returns and start tasks of its own.
    def new(*args, **options, &block)
      return __nui_new(*args, **options, &block) unless Runner.code_task?(Task.current)
      place = Runner.reserve_task
      task = nil
      begin
        task = __nui_new(*args, **options) do
          Runner.adopt_current(place)
          block.call
        end
      ensure
        Runner.settle_task(task, place)
      end
      task
    end
  end
end
