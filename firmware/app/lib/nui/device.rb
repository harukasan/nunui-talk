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
    !stick.nil? && stick.attached?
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
    event && unpacked(event)
  end

  # What is heard now, [value, ms so far], while poll tells of it only once it
  # has ended. value is nil while nothing is heard. nil when not listening.
  def self.current
    return nil unless @mode
    run = PDMMic.tone_current
    run && unpacked(run)
  end

  # [value, ms] of the C side, with the value as an index in each group.
  def self.unpacked(event)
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

# How long the code has been running, in ms, with what it waited. For a code
# that has to end in time, such as a long calculation.
def elapsed_ms
  Runner.elapsed_ms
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
# arguments raise here, so that the code is fixed through fix instead of
# never hearing a choice.
# other: true with choices returns what was heard when it was none of them, so
# that the code can tell another answer from silence (nil).
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil, other: false)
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
  raise ArgumentError, "listen takes other: with choices" if other && !choices
  mode = number ? "number" : (word ? "word" : nil)
  DeviceRequest.call(:listen, choices, seconds, mode, start, other)
end

# Asks the LLM a short question, and returns its answer in hiragana, or nil.
# It takes 1 to 3 seconds.
def ask(question)
  question = question.to_s
  raise ArgumentError, "ask takes a question of 1 to 2000 characters" if question.empty? || question.size > 2000
  DeviceRequest.call(:ask, question)
end

# What web_search takes, as the server checks it too (docs/rpc.md).
module WebSearch
  MAX_QUESTION = 2000
  MAX_FIELDS = 8
  MAX_NAME = 32
  MAX_ABOUT = 200
  MAX_COUNT = 5

  # Raises unless fields is a Hash of names with what goes in each.
  def self.check_fields(fields)
    unless fields.is_a?(Hash) && fields.size >= 1 && fields.size <= MAX_FIELDS
      raise ArgumentError, "web_search takes a Hash of 1 to #{MAX_FIELDS} fields: #{fields.inspect}"
    end
    names = fields.keys
    i = 0
    while i < names.size
      name = names[i]
      about = fields[name]
      unless name.is_a?(String) && !name.empty? && name.size <= MAX_NAME &&
             about.is_a?(String) && !about.empty? && about.size <= MAX_ABOUT
        raise ArgumentError, "web_search takes fields as \"name\" => \"what goes in it\": #{name.inspect}"
      end
      i += 1
    end
  end
end

# Searches the web, and returns what it found in hiragana, or nil when it found
# nothing or could not search. It takes 10 to 55 seconds, and the nui says that
# it is looking.
# Without fields, the answer is one String. With fields, a Hash of names with
# what goes in each ({ "quiz" => "問題文", "answer" => "正しい答え" }), it is an
# Array of up to count: Hashes with those names.
# no_repeat: true leaves out what the same question found before on this nui.
# One code may search MAX_WEB_SEARCHES times (app.rb), and gets nil after that.
def web_search(question, fields = nil, count: 1, no_repeat: false)
  question = question.to_s
  if question.empty? || question.size > WebSearch::MAX_QUESTION
    raise ArgumentError, "web_search takes a question of 1 to #{WebSearch::MAX_QUESTION} characters"
  end
  unless count.is_a?(Integer) && count >= 1 && count <= WebSearch::MAX_COUNT
    raise ArgumentError, "web_search takes count: 1 to #{WebSearch::MAX_COUNT}: #{count.inspect}"
  end
  raise ArgumentError, "web_search takes count: with fields" if count > 1 && !fields
  WebSearch.check_fields(fields) if fields
  items = DeviceRequest.call(:web_search, question, fields, count, no_repeat ? true : false)
  return nil if items.nil? || items.empty?
  fields ? items : items[0]["answer"]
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

# The skills (わざ) of this nui, and the proposals to make new ones.
module Skill
  # The start of the error for a skill that the nui does not have. The nui
  # does not send it to fix, as the skill did not come: the code is right.
  MISSING = "Skill.run: this nui does not have the skill"

  @cache = nil

  def self.cache=(cache)
    @cache = cache
  end

  # Runs a skill of this nui by its name, inside this code, and returns once
  # it has ended. An exception in the skill goes up to here, and the skill's
  # local variables are its own. The nui keeps the skills that the server
  # named in its replies (nui/skill_cache.rb).
  # The skill reads the arguments with Skill.args. The task that runs it keeps
  # them, so that two tasks may run skills side by side, and those of a skill
  # that runs another are back once that one has ended.
  #
  # The cache is told how the skill went, for the server. Not when the code is
  # stopped: the loop knows why, and the task may end without its ensure.
  def self.run(name, **args)
    cache = @cache
    path = cache && cache.path(name.to_s)
    raise NameError, "#{MISSING} \"#{name}\"" unless path
    task = Task.current
    outer = task.__nui_skill_args
    begin
      task.__nui_skill_args = args
      load(path)
      cache.ended(name.to_s)
    rescue Exception => e
      unless e.is_a?(Runner::Stop)
        cache.ended(name.to_s, "#{e.message} (#{e.class})")
        task.__nui_skill_error = e
      end
      raise e
    ensure
      task.__nui_skill_args = outer
    end
    nil
  end

  # What the skill that this task runs was given: { name: value }, {} when it
  # was given nothing, or outside a skill.
  def self.args
    Task.current.__nui_skill_args || {}
  end

  # Accepts a proposal to make a skill, which the server offered in a reply,
  # so that the server starts making it. Only the code that the server writes
  # for the offer calls it, after the speaker said yes: the id is the
  # server's, and the LLM never sees it. Returns whether it started, or nil
  # when the nui could not hear that from the server: the loop then finds out,
  # and tells.
  def self.accept_proposal(id)
    id = id.to_s
    raise ArgumentError, "Skill.accept_proposal takes the id of a proposal" if id.empty? || id.size > 64
    DeviceRequest.call(:accept_proposal, id)
  end

  # Gives the server the answer to what it asked about the skill that it makes,
  # nil when nobody answered. Only the code that the server writes to ask calls
  # it, with the server's id, which the LLM never sees. Returns whether the
  # server still waited for the answer; false also when it cannot be reached.
  def self.answer_question(id, answer)
    id = id.to_s
    raise ArgumentError, "Skill.answer_question takes the id of a question" if id.empty? || id.size > 64
    DeviceRequest.call(:answer_question, id, answer.nil? ? nil : answer.to_s) == true
  end

  # Deletes a skill of this nui by its name. Only the code that the server
  # writes to ask about it calls it, after the speaker said yes. The server
  # keeps the skill, and its owner can restore it in the dashboard. Returns
  # whether it was deleted; false also when the server cannot be reached.
  def self.delete(name)
    name = name.to_s
    raise ArgumentError, "Skill.delete takes the name of a skill" if name.empty? || name.size > 100
    DeviceRequest.call(:delete_skill, name) == true
  end
end

# Tasks that the code starts with Task.new are the code's: Runner counts them,
# and stops them when the code ends. Tasks started by anything else are left
# alone. terminate on one of the code's tasks stops it as Runner does, so that
# its ensure clauses run and a lock it holds is given back.
class Task
  # The arguments of the skill that the task runs, for Skill.args.
  attr_accessor :__nui_skill_args
  # The exception that ended a skill in the task last, for Runner.
  attr_accessor :__nui_skill_error

  alias_method :__nui_terminate, :terminate

  def terminate
    return __nui_terminate if equal?(Task.current) || !Runner.code_task?(self)
    Runner.stop_tasks_of_code([self])
    self
  end

  class << self
    alias_method :__nui_new, :new

    # The new task records itself as the code's before it runs the block, as
    # it may run before Task.new returns and start tasks of its own. A task of
    # a skill has the arguments of the skill.
    def new(*args, **options, &block)
      return __nui_new(*args, **options, &block) unless Runner.code_task?(Task.current)
      skill_args = Task.current.__nui_skill_args
      place = Runner.reserve_task
      task = nil
      begin
        task = __nui_new(*args, **options) do
          Runner.adopt_current(place)
          Task.current.__nui_skill_args = skill_args
          block.call
        end
      ensure
        Runner.settle_task(task, place)
      end
      task
    end
  end
end
