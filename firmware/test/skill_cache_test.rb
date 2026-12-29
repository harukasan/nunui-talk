require_relative "test_helper"
require_relative "fake_rpc_socket"
require "tmpdir"
require "fileutils"
require "nui/rpc"
require "nui/skill_cache"

class SkillCacheTest < Minitest::Test
  REV = "222e523"
  ID1 = "0123456789abcdef"
  ID2 = "fedcba9876543210"

  def setup
    Machine.millis = 0
    @dir = Dir.mktmpdir
    @socket = FakeRpcSocket.new
    @conn = Rpc::Connection.new(@socket)
  end

  def teardown
    FileUtils.remove_entry(@dir)
  end

  def cache(limit_bytes: 100_000, revision: REV)
    SkillCache.new(dir: "#{@dir}/skills", limit_bytes: limit_bytes, revision: revision)
  end

  def ref(name, id, bytes = 4) = { "name" => name, "id" => id, "seconds" => 2, "bytes" => bytes }

  # The server's answer to the nth code.get: its result, then the bytes.
  def answer(id, bytes, picoruby: "#{REV}0000000000000000000000000000000000")
    @socket.arrive({ "id" => id, "result" => { "picoruby" => picoruby }, "bytes" => bytes.bytesize })
    @socket.arrive_binary(bytes)
  end

  # A fetch's frames give nothing to the caller: polls until all are read.
  def drain
    20.times { @conn.poll }
  end

  def test_fetches_the_skills_it_does_not_have_and_runs_them_by_name
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    assert_equal [{ "id" => 1, "method" => "code.get", "params" => { "id" => ID1 } }], @socket.sent
    assert c.fetching?
    assert_nil c.path("ひかる")
    answer(1, "MRB!")
    capture_io { drain }
    refute c.fetching?
    assert_equal "#{@dir}/skills/#{ID1}.mrb", c.path("ひかる")
    assert_equal "MRB!", File.binread(c.path("ひかる"))
    assert_equal [1, 4], c.stats
  end

  # A cache that has ひかる and なる.
  def filled
    c = cache
    c.learn([ref("ひかる", ID1), ref("なる", ID2)])
    capture_io { c.fetch(@conn) }
    answer(1, "AAAA")
    answer(3, "BBBB")
    capture_io { drain }
    c
  end

  def test_tells_how_each_skill_of_a_code_went_once
    c = filled
    assert_nil c.take_ended("stopped")
    Machine.millis = 1000
    c.path("ひかる")
    Machine.millis = 1200
    c.ended("ひかる")
    c.path("なる")
    # Again in the same code: one of each, until it last ended.
    c.path("ひかる")
    Machine.millis = 1500
    c.ended("ひかる")
    Machine.millis = 2000
    # なる had not returned as the code ended.
    assert_equal [
      { "id" => ID1, "name" => "ひかる", "result" => "done", "ms" => 500 },
      { "id" => ID2, "name" => "なる", "result" => "stopped", "ms" => 800 },
    ], c.take_ended("stopped")
    assert_nil c.take_ended("stopped")
    # A skill that the nui does not have never ran.
    c.path("ない")
    assert_nil c.take_ended("stopped")
  end

  # Runs the block while another task counts a run, and gives the lock back
  # at the block's first wait. Returns whether the block waited for it.
  def while_another_counts(c)
    lock = c.instance_variable_get(:@runs_lock)
    counting = Task.allocate
    me = Task.current
    Task.current = counting
    lock.lock
    Task.current = me
    waited = false
    lock.define_singleton_method(:sleep_ms) do |_|
      waited = true
      Task.current = counting
      unlock
      Task.current = me
    end
    yield
    waited
  ensure
    Task.current = nil
  end

  def test_tasks_that_run_a_skill_side_by_side_are_counted_one_at_a_time
    c = filled
    assert while_another_counts(c) { c.path("ひかる") }
    c.path("ひかる")
    assert while_another_counts(c) { c.ended("ひかる") }
    assert_nil c.instance_variable_get(:@runs_lock).owner
    # One of the two has not returned.
    assert_equal "stopped", c.take_ended("stopped")[0]["result"]
  end

  def test_an_error_in_any_of_the_runs_of_a_skill_counts
    c = filled
    c.path("ひかる")
    c.ended("ひかる", "だめ (RuntimeError)" + "。" * 400)
    c.path("ひかる")
    c.ended("ひかる", "もっとだめ")
    c.path("ひかる")
    c.ended("ひかる")
    c.path("なる")
    hikaru, naru = c.take_ended("error", "a task failed")
    assert_equal "error", hikaru["result"]
    assert hikaru["error"].start_with?("だめ (RuntimeError)")
    assert_equal SkillCache::MAX_ERROR, hikaru["error"].size
    assert_equal ["error", "a task failed"], naru.values_at("result", "error")
  end

  def test_gives_each_skill_that_a_code_started_once
    c = cache
    # あかり has the same code as ひかる.
    c.learn([ref("ひかる", ID1), ref("なる", ID2), ref("あかり", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "AAAA")
    answer(3, "BBBB")
    capture_io { drain }
    c.code_starts
    c.path("ひかる")
    c.path("ひかる")
    c.path("ない")
    c.path("なる")
    c.path("あかり")
    hikaru = { "id" => ID1, "name" => "ひかる" }
    assert_equal hikaru, c.take_started
    assert_equal({ "id" => ID2, "name" => "なる" }, c.take_started)
    assert_equal({ "id" => ID1, "name" => "あかり" }, c.take_started)
    assert_nil c.take_started
    c.path("ひかる")
    assert_nil c.take_started
    c.code_starts
    c.path("ひかる")
    assert_equal hikaru, c.take_started
  end

  def test_does_not_fetch_what_it_has_or_what_is_coming
    c = cache
    c.learn([ref("ひかる", ID1), ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    c.learn([ref("ひかる", ID1)])
    c.fetch(@conn)
    assert_equal 1, @socket.sent.size
    answer(1, "MRB!")
    capture_io { drain }
    c.learn([ref("ひかる", ID1)])
    c.fetch(@conn)
    assert_equal 1, @socket.sent.size
    refute c.fetching?
  end

  def test_forgets_the_name_of_a_skill_that_is_gone
    c = cache
    c.learn([ref("ひかる", ID1), ref("あかり", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!")
    capture_io { drain }
    c.learn([{ "name" => "ひかる", "id" => nil }, { "name" => "ない", "id" => nil }])
    refute c.fetching?
    assert_nil c.path("ひかる")
    # Another skill of the same code still runs, also after a restart.
    c = cache
    assert_nil c.path("ひかる")
    assert_equal "#{@dir}/skills/#{ID1}.mrb", c.path("あかり")
    # Restored: the code is still there, so nothing is fetched.
    c.learn([ref("ひかる", ID1)])
    refute c.fetching?
    assert_equal "#{@dir}/skills/#{ID1}.mrb", c.path("ひかる")
  end

  def test_a_name_points_to_the_version_the_server_named_last
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "OLD!")
    capture_io { drain }
    c.learn([ref("ひかる", ID2)])
    capture_io { c.fetch(@conn) }
    # Until the new version has come, the nui does not run the old one.
    assert_nil c.path("ひかる")
    answer(3, "NEW!")
    capture_io { drain }
    assert_equal "NEW!", File.binread(c.path("ひかる"))
  end

  def test_keeps_the_skills_for_the_next_start
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!")
    capture_io { drain }
    again = cache
    assert_equal "#{@dir}/skills/#{ID1}.mrb", again.path("ひかる")
    assert_equal [1, 4], again.stats
  end

  def test_keeps_to_a_smaller_limit_at_the_next_start
    c = cache
    c.learn([ref("ひかる", ID1), ref("なる", ID2)])
    capture_io { c.fetch(@conn) }
    answer(1, "AAAA")
    answer(3, "BBBB")
    capture_io { drain }
    smaller = nil
    capture_io { smaller = cache(limit_bytes: 4) }
    # The one fetched last is kept, as the index does not keep each run.
    assert_equal [1, 4], smaller.stats
    assert_nil smaller.path("ひかる")
    assert smaller.path("なる")
    refute File.exist?("#{@dir}/skills/#{ID1}.mrb")
    assert_equal [1, 4], cache(limit_bytes: 4).stats
  end

  def test_deletes_at_the_start_what_a_restart_left_half_written
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!")
    capture_io { drain }
    File.binwrite("#{@dir}/skills/#{ID2}.mrb.part", "MR")
    File.binwrite("#{@dir}/skills/#{ID2}.mrb", "ORPHAN")
    again = cache
    assert_equal ["#{ID1}.mrb", "index.json"], Dir.children("#{@dir}/skills").sort
    assert again.path("ひかる")
  end

  def test_clears_the_skills_of_another_picoruby
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!")
    capture_io { drain }
    other = nil
    capture_io { other = cache(revision: "abcdef0") }
    assert_nil other.path("ひかる")
    refute File.exist?("#{@dir}/skills/#{ID1}.mrb")
  end

  def test_refuses_a_skill_compiled_by_another_picoruby
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!", picoruby: "abcdef0")
    out, = capture_io { drain }
    assert_match(/compiled by PicoRuby abcdef0/, out)
    refute c.fetching?
    assert_nil c.path("ひかる")
    assert_empty Dir.children("#{@dir}/skills").grep(/mrb/)
  end

  def test_drops_a_skill_whose_bytes_do_not_all_come
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    @socket.arrive({ "id" => 1, "result" => { "picoruby" => REV }, "bytes" => 8 })
    @socket.arrive_binary("MRB!")
    capture_io { drain }
    assert c.fetching?
    out, = capture_io { @conn.finish }
    assert_match(/the connection closed/, out)
    refute c.fetching?
    assert_nil c.path("ひかる")
    assert_empty Dir.children("#{@dir}/skills").grep(/mrb/)
  end

  def test_an_error_from_the_server_ends_the_fetch
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    @socket.arrive({ "id" => 1, "error" => "not_found", "message" => "no such code" })
    out, = capture_io { drain }
    assert_match(/not_found: no such code/, out)
    refute c.fetching?
  end

  def test_deletes_the_skills_run_longest_ago_to_make_room
    c = cache(limit_bytes: 8)
    c.learn([ref("ひかる", ID1), ref("なる", ID2)])
    capture_io { c.fetch(@conn) }
    answer(1, "AAAA")
    answer(3, "BBBB")
    capture_io { drain }
    c.path("ひかる")
    id3 = "00000000000000aa"
    c.learn([ref("まわる", id3)])
    capture_io { c.fetch(@conn) }
    answer(5, "CCCC")
    capture_io { drain }
    assert c.path("ひかる")
    assert_nil c.path("なる")
    assert c.path("まわる")
    assert_equal [2, 8], c.stats
    refute File.exist?("#{@dir}/skills/#{ID2}.mrb")
  end

  def test_deletes_nothing_for_a_skill_that_does_not_all_come
    c = cache(limit_bytes: 8)
    c.learn([ref("ひかる", ID1), ref("なる", ID2)])
    capture_io { c.fetch(@conn) }
    answer(1, "AAAA")
    answer(3, "BBBB")
    capture_io { drain }
    c.learn([ref("まわる", "00000000000000aa")])
    capture_io { c.fetch(@conn) }
    @socket.arrive({ "id" => 5, "result" => { "picoruby" => REV }, "bytes" => 4 })
    @socket.arrive_binary("CC")
    capture_io { drain }
    capture_io { @conn.finish }
    assert_equal [2, 8], c.stats
  end

  def test_refuses_a_skill_larger_than_the_cache_and_keeps_the_others
    c = cache(limit_bytes: 4)
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(1, "MRB!")
    capture_io { drain }
    c.learn([ref("なる", ID2)])
    capture_io { c.fetch(@conn) }
    answer(3, "LARGE")
    out, = capture_io { drain }
    assert_match(/more than the cache takes/, out)
    assert_nil c.path("なる")
    assert c.path("ひかる")
    assert_equal [1, 4], c.stats
  end

  def test_takes_only_ids_that_can_be_file_names
    c = cache
    c.learn([ref("ひかる", "../../etc/nui"), { "name" => 1, "id" => ID1 }, "ひかる", ref("なる", ID1.upcase)])
    c.fetch(@conn)
    assert_empty @socket.sent
    refute c.fetching?
  end

  def test_stops_waiting_for_a_server_that_never_answers
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    Machine.millis += SkillCache::FETCH_MS
    assert c.fetching?
    Machine.millis += 1
    out, = capture_io { refute c.fetching? }
    assert_match(/no answer in 30000ms/, out)
    assert_equal 0, @conn.fetching
  end

  def test_stops_waiting_for_bytes_that_stop_coming_and_can_fetch_again
    c = cache
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    @socket.arrive({ "id" => 1, "result" => { "picoruby" => REV }, "bytes" => 8 })
    @socket.arrive_binary("MRB!")
    capture_io { drain }
    assert File.exist?("#{@dir}/skills/#{ID1}.mrb.part")
    Machine.millis += SkillCache::FETCH_MS + 1
    capture_io { refute c.fetching? }
    assert_equal 0, @conn.fetching
    refute File.exist?("#{@dir}/skills/#{ID1}.mrb.part")
    # The rest that comes late is dropped.
    @socket.arrive_binary("LATE")
    capture_io { drain }
    assert_nil c.path("ひかる")
    c.learn([ref("ひかる", ID1)])
    capture_io { c.fetch(@conn) }
    answer(3, "MRB!")
    capture_io { drain }
    assert_equal "MRB!", File.binread(c.path("ひかる"))
  end

  def test_reads_the_revision_from_ruby_description
    assert_match(/\A\h{7,}\z/, SkillCache.revision.to_s) if RUBY_DESCRIPTION.include?("revision ")
  end
end
