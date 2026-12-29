# While the server makes a skill (a coding job), asks it now and then whether
# the skill is done. It never waits for the answer: tend sends the question and
# returns, and the connection gives the answer to result when it comes, also
# when a talk is reading the connection then. The server takes the notice as
# told once it has sent it, so the speech is kept until tend gives it.
#
#   watch = SkillCodingJobWatch.new(link)
#   watch.start          # the server started making a skill
#   speech = watch.tend  # from the main loop: what to say now, or nil
#
# What the nui cannot ask before CHECKS_MS, or after it starts again, comes
# with the reply of the next talk.
class SkillCodingJobWatch
  # How often it asks, how long it goes on asking (the server stops making a
  # skill after 15 minutes, SKILL_CODING_JOB_MAX_MINUTES), and how long the
  # connection may stay silent before the answer counts as lost. It asks later
  # after a failure, as the loop waits while the link connects again, which
  # takes seconds when the server cannot be reached.
  CHECK_MS = 4000
  RETRY_MS = 30_000
  CHECKS_MS = 20 * 60_000
  ANSWER_MS = 5000

  def initialize(link)
    @link = link
    # When to ask next, or nil: nothing to ask, or the answer is on its way.
    @next_at = nil
    @started_at = 0
    # When it asked, until the answer comes.
    @asked_at = nil
    @speech = nil
  end

  def start
    @started_at = Machine.board_millis
    @next_at = @started_at + CHECK_MS unless @asked_at
  end

  # Without a block, as it runs on every turn of the loop.
  def tend
    if @asked_at
      hear
    elsif @next_at && Machine.board_millis >= @next_at
      ask
    end
    speech = @speech
    @speech = nil
    speech
  end

  # From the connection: the answer.
  def result(answer)
    # An answer to a question from before start says nothing of the new job.
    over = answer["working"] != true && @asked_at > @started_at
    @speech = answer["speech"] if answer["speech"]
    @asked_at = nil
    ask_after(CHECK_MS) unless over
  end

  # From the connection: an error, or it closed before the answer.
  def failed(why)
    puts "nui: skill.coding_job_notices: #{why}"
    @asked_at = nil
    ask_after(RETRY_MS)
  end

  private

  def ask
    @next_at = nil
    @asked_at = Machine.board_millis
    @link.ask("skill.coding_job_notices", {}, self)
  rescue => e
    failed("#{e.message} (#{e.class})")
  end

  # The loop may have been busy since the question, with a talk for example, so
  # the silence counts from the last frame, and only after a look for the next.
  def hear
    @link.pump
    return unless @asked_at
    heard = @link.received_at
    heard = @asked_at if heard < @asked_at
    # Closing the connection calls failed.
    @link.drop("no answer in #{ANSWER_MS}ms") if Machine.board_millis - heard >= ANSWER_MS
  end

  def ask_after(ms)
    now = Machine.board_millis
    @next_at = now + ms if now - @started_at < CHECKS_MS
  end
end
