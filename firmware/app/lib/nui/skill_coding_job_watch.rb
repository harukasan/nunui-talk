# While the server makes a skill (a coding job), asks it now and then whether
# the skill is done, or whether there is a question about it. It never waits for the answer: tend sends the question and
# returns, and the connection gives the answer to result when it comes, also
# when a talk is reading the connection then. The server takes the notice as
# told and the question as asked once it has sent them, so the answer is kept
# until tend gives it.
#
#   watch = SkillCodingJobWatch.new(link)
#   watch.start        # the server started making a skill, or the nui started
#                      # and does not know whether the server makes one
#   watch.check(id)    # the nui accepted the proposal with this id, and did not
#                      # hear whether the server started: finds out first
#   news = watch.tend  # from the main loop: nil, or a Hash with "speech" to
#                      # say, and "code" (with "seconds") to run after it
#
# When the server makes no skill, it asks once and stops. What the nui cannot
# ask before CHECKS_MS comes with the reply of the next talk.
class SkillCodingJobWatch
  # How often it asks, how long it goes on asking (the server stops making a
  # skill after 15 minutes, SKILL_CODING_JOB_MAX_MINUTES, besides 5 minutes at
  # most for each of 2 questions), and how long the
  # connection may stay silent before the answer counts as lost. It asks later
  # after a failure, as the loop waits while the link connects again, which
  # takes seconds when the server cannot be reached.
  CHECK_MS = 4000
  RETRY_MS = 30_000
  CHECKS_MS = 30 * 60_000
  ANSWER_MS = 5000

  def initialize(link)
    @link = link
    # When to ask next, or nil: nothing to ask, or the answer is on its way.
    @next_at = nil
    @started_at = 0
    # When it asked, until the answer comes.
    @asked_at = nil
    # The proposal to ask about first, and the one that it asked about last.
    @unsure = nil
    @checking = nil
    @news = nil
  end

  def start
    @unsure = nil
    watch
  end

  def check(proposal_id)
    @unsure = proposal_id
    watch
  end

  # Without a block, as it runs on every turn of the loop.
  def tend
    if @asked_at
      hear
    elsif @next_at && Machine.board_millis >= @next_at
      ask
    end
    news = @news
    @news = nil
    news
  end

  # From the connection: the answer.
  def result(answer)
    # An answer to a question from before start says nothing of the new job.
    # The answer about a proposal says nothing of a job that is over, whose
    # notice comes with the news.
    over = answer["working"] != true && @asked_at > @started_at && !@checking
    @unsure = nil if @unsure == @checking
    @news = answer if answer["speech"] || answer["code"]
    @asked_at = nil
    ask_after(CHECK_MS) unless over
  end

  # From the connection: an error, or it closed before the answer.
  def failed(why)
    puts "nui: skill job: #{why}"
    @asked_at = nil
    ask_after(RETRY_MS)
  end

  private

  def watch
    @started_at = Machine.board_millis
    @next_at = @started_at + CHECK_MS unless @asked_at
  end

  def ask
    @next_at = nil
    @asked_at = Machine.board_millis
    @checking = @unsure
    if @checking
      @link.ask("skill.check_proposal", { "id" => @checking }, self)
    else
      @link.ask("skill.coding_job_news", {}, self)
    end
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
