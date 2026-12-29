require "json"
require "nui/device" # DeviceLock

# The skills (わざ) that the nui keeps, compiled (mrb), so that a code runs
# one by name with Skill.run("名前") (nui/device.rb). The server keeps the
# skills; the nui keeps copies of those its codes have run. A reply from the
# server names the skills that its code runs ("skills" in docs/rpc.md), and
# the nui fetches those it does not have with code.get, while it speaks.
#
#   cache = SkillCache.new(limit_bytes: 100_000)
#   cache.learn(reply["skills"])      # the names, and what to fetch
#   cache.fetch(conn)                 # sends code.get for what is missing
#   cache.fetching?                   # whether some are still coming
#   cache.path("名前")                 # the mrb to load, or nil
#   cache.code_starts                 # before each code
#   cache.take_started                # the skills it ran, one by one
#   cache.ended("名前", error)         # a skill returned, or had an exception
#   cache.take_ended("stopped")       # once the code ended: how they went
#
# The files are /home/skills/<id>.mrb, and index.json, which keeps the name,
# seconds and size of each, and when it was last run. When the skills are
# more than limit_bytes in all, those run longest ago are deleted.
class SkillCache
  DIR = "/home/skills"
  DEFAULT_LIMIT_BYTES = 100_000
  # A fetch that has not ended by then is no longer waited for. The
  # connection fails its fetches when it closes, so this is only for a
  # server that never answers.
  FETCH_MS = 30_000
  # The most characters of an exception's message that the server is told.
  MAX_ERROR = 300

  # The revision of the PicoRuby that runs, which compiled mrb must match:
  # the short hash in RUBY_DESCRIPTION, "... (2026-12-27 revision 222e523) [...]".
  def self.revision
    d = RUBY_DESCRIPTION
    i = d.index("revision ")
    return nil unless i
    j = d.index(")", i)
    j ? d[(i + 9)...j] : nil
  end

  attr_reader :revision, :limit_bytes

  def initialize(dir: DIR, limit_bytes: DEFAULT_LIMIT_BYTES, revision: SkillCache.revision)
    @dir = dir
    @limit_bytes = limit_bytes
    @revision = revision
    # By id: { "name", "seconds", "bytes", "used" } of the mrb kept.
    @skills = {}
    # By name: the id of the version that the server last named.
    @names = {}
    # Grows each time a skill is run, for which ran longest ago.
    @seq = 0
    # The refs to fetch, and the fetches on their way by id:
    # [when it was sent, the connection, the call's id, the sink].
    @wanted = []
    @coming = {}
    # The names of the skills that the code ran, and those of the skills that
    # take_started has not given yet: { "id", "name" }.
    @ran = {}
    @started = []
    # By name: how the skills that the code ran go, for take_ended.
    # Changed under the lock, as tasks of a code may run the same skill side by
    # side, and be switched in the middle of counting it.
    @runs = {}
    @runs_lock = DeviceLock.new("skill runs")
    Dir.mkdir(@dir) unless Dir.exist?(@dir)
    read_index
    tidy
  end

  def index_path
    "#{@dir}/index.json"
  end

  def mrb_path(id)
    "#{@dir}/#{id}.mrb"
  end

  # How many skills are kept, and their bytes in all.
  def stats
    bytes = 0
    @skills.each_value { |s| bytes += s["bytes"].to_i }
    [@skills.size, bytes]
  end

  # Takes the skills that a reply's code runs: their names point to these
  # versions from now on, and those not kept are to be fetched. One whose id is
  # nil was deleted or stopped: the nui no longer runs it by its name.
  def learn(refs)
    @wanted = []
    return unless refs.is_a?(Array)
    changed = false
    i = 0
    while i < refs.size
      ref = refs[i]
      i += 1
      if gone_ref?(ref)
        changed = true if @names.delete(ref["name"])
        next
      end
      next unless valid_ref?(ref)
      id = ref["id"]
      name = ref["name"]
      unless @names[name] == id
        @names[name] = id
        changed = true
      end
      @wanted << ref unless @skills.key?(id) || @coming.key?(id) || wanted?(id)
    end
    write_index if changed
  end

  # Sends code.get for each skill that learn found missing.
  def fetch(conn)
    wanted = @wanted
    @wanted = []
    i = 0
    while i < wanted.size
      ref = wanted[i]
      i += 1
      sink = Fetch.new(self, ref)
      @coming[ref["id"]] = [Machine.board_millis, conn, conn.fetch("code.get", { "id" => ref["id"] }, sink), sink]
    end
  end

  def fetching?
    return true unless @wanted.empty?
    return false if @coming.empty?
    now = Machine.board_millis
    ids = @coming.keys
    i = 0
    while i < ids.size
      coming = @coming[ids[i]]
      i += 1
      next unless coming && now - coming[0] > FETCH_MS
      # The connection drops what comes for it from now on, and the sink
      # deletes the part it wrote.
      coming[1].forget(coming[2])
      coming[3].failed("no answer in #{FETCH_MS}ms")
    end
    !@coming.empty?
  end

  # The mrb of the skill that the name points to, or nil if the nui does not
  # have it. Called from the code's task: marks it as run, without writing
  # the index, which waits for the next change.
  def path(name)
    id = @names[name]
    return nil unless id
    skill = @skills[id]
    return nil unless skill
    @seq += 1
    skill["used"] = @seq
    unless @ran[name]
      @ran[name] = true
      @started << { "id" => id, "name" => name }
    end
    begun(id, name)
    mrb_path(id)
  end

  # The skill that path gave has returned, or had an exception with this
  # message. Called from the code's task. Not called for a skill that is
  # stopped, or that ended the code with think.
  def ended(name, error = nil)
    begin
      @runs_lock.lock
      run = @runs[name]
      return unless run
      run["open"] -= 1
      run["ended"] = Machine.board_millis
      run["error"] ||= error[0, MAX_ERROR] if error
    ensure
      @runs_lock.unlock
    end
  end

  # How each skill of the code went, for the server to keep: { "id", "name",
  # "result", "ms" }, with "error" after an exception. Called once the code has
  # ended, so without the lock, which its tasks gave back: a skill that had not returned by then went as `result` and `error`
  # say. One of each skill, however often the code ran it, and an exception in
  # any of them counts. ms is from when it was first run until it last ended.
  # nil when the code ran none, as the loop asks on every turn.
  def take_ended(result, error = nil)
    return nil if @runs.empty?
    runs = @runs
    @runs = {}
    ended = []
    names = runs.keys
    i = 0
    while i < names.size
      name = names[i]
      i += 1
      run = runs[name]
      if run["open"] > 0
        run["ended"] = Machine.board_millis
        run["error"] ||= error[0, MAX_ERROR] if error
      end
      went = run["open"] > 0 ? result : "done"
      went = "error" if run["error"]
      told = { "id" => run["id"], "name" => name, "result" => went, "ms" => run["ended"] - run["begun"] }
      told["error"] = run["error"] if run["error"]
      ended << told
    end
    ended
  end

  # A new code starts: the skills that it runs are given to take_started again.
  def code_starts
    @ran = {}
  end

  # The next skill that the code has started, { "id", "name" }, for the server
  # to show, or nil. Each is given once for a code, also when it runs the skill
  # in a loop. Two skills with the same code have the same id, so by name.
  # path adds to them from the code's task, so they are taken one by one.
  def take_started
    @started.shift
  end

  # From Fetch, once the bytes of a skill have all come.
  def kept(ref, bytes)
    id = ref["id"]
    @coming.delete(id)
    @seq += 1
    @skills[id] = { "name" => ref["name"], "seconds" => ref["seconds"], "bytes" => bytes, "used" => @seq }
    make_room(0, id)
    write_index
  end

  def failed(ref, why)
    @coming.delete(ref["id"])
    puts "nui: skill #{ref['name']}: #{why}"
  end

  # Deletes the skills run longest ago until `bytes` more fit, keeping the
  # skill `keep`. Returns whether they fit.
  def make_room(bytes, keep = nil)
    # Nothing is deleted for a skill that would not fit even alone.
    return false if bytes > @limit_bytes
    while true
      _, total = stats
      return true if total + bytes <= @limit_bytes
      oldest = nil
      @skills.each do |id, skill|
        next if id == keep
        oldest = id if oldest.nil? || skill["used"].to_i < @skills[oldest]["used"].to_i
      end
      return false unless oldest
      forget(oldest)
    end
  end

  # Deletes every skill, as when the PicoRuby changed and the mrb cannot run.
  def clear
    ids = @skills.keys
    i = 0
    while i < ids.size
      delete_file(mrb_path(ids[i]))
      i += 1
    end
    @skills = {}
    @names = {}
    write_index
  end

  private

  # Counts a skill that the code starts.
  def begun(id, name)
    begin
      @runs_lock.lock
      now = Machine.board_millis
      run = (@runs[name] ||= { "id" => id, "begun" => now, "ended" => now, "open" => 0, "error" => nil })
      run["open"] += 1
    ensure
      @runs_lock.unlock
    end
  end

  def wanted?(id)
    i = 0
    while i < @wanted.size
      return true if @wanted[i]["id"] == id
      i += 1
    end
    false
  end

  def gone_ref?(ref)
    ref.is_a?(Hash) && ref["name"].is_a?(String) && ref.key?("id") && ref["id"].nil?
  end

  def valid_ref?(ref)
    ref.is_a?(Hash) && ref["name"].is_a?(String) && code_id?(ref["id"])
  end

  # 16 hex digits, as the server names a code; the id becomes a file name.
  def code_id?(id)
    return false unless id.is_a?(String) && id.size == 16
    i = 0
    while i < 16
      return false unless "0123456789abcdef".include?(id[i])
      i += 1
    end
    true
  end

  def forget(id)
    puts "nui: skill #{@skills[id]['name']} deleted to make room"
    @skills.delete(id)
    delete_file(mrb_path(id))
  end

  def delete_file(path)
    File.unlink(path) if File.exist?(path)
  rescue => e
    puts "nui: skills: cannot delete #{path}: #{e.message}"
  end

  # A cache written by another PicoRuby, or that cannot be read, is cleared.
  def read_index
    index = File.exist?(index_path) ? JSON.parse(File.open(index_path, "r") { |f| f.read }) : nil
    if index.is_a?(Hash) && index["pr"] == @revision
      @skills = index["skills"].is_a?(Hash) ? index["skills"] : {}
      @names = index["names"].is_a?(Hash) ? index["names"] : {}
      @seq = index["seq"].to_i
      drop_missing_files
    elsif index
      puts "nui: skills were compiled for another PicoRuby, clearing them"
      @skills = index["skills"].is_a?(Hash) ? index["skills"] : {}
      clear
    end
  rescue => e
    puts "nui: skills: cannot read the index: #{e.message}"
    @skills = {}
    @names = {}
  end

  # At the start: deletes the files that the index does not keep, such as the
  # <id>.mrb.part of a fetch that a restart cut, and the skills over
  # limit_bytes, as when skill_bytes was made smaller.
  def tidy
    stray = []
    dir = Dir.open(@dir)
    begin
      while (name = dir.read)
        next if name == "." || name == ".." || name == "index.json"
        stray << name unless name.end_with?(".mrb") && @skills.key?(name[0, name.size - 4])
      end
    ensure
      dir.close
    end
    i = 0
    while i < stray.size
      delete_file("#{@dir}/#{stray[i]}")
      i += 1
    end
    kept = @skills.size
    make_room(0)
    write_index if @skills.size != kept
  rescue => e
    puts "nui: skills: cannot tidy #{@dir}: #{e.message}"
  end

  def drop_missing_files
    ids = @skills.keys
    i = 0
    while i < ids.size
      @skills.delete(ids[i]) unless File.exist?(mrb_path(ids[i]))
      i += 1
    end
  end

  def write_index
    index = { "pr" => @revision, "seq" => @seq, "skills" => @skills, "names" => @names }
    File.open(index_path, "w") { |f| f.write(JSON.generate(index)) }
  rescue => e
    puts "nui: skills: cannot write the index: #{e.message}"
  end

  # The sink of one code.get (Rpc::Connection#fetch): writes the bytes to
  # <id>.mrb.part, and renames it once they have all come.
  class Fetch
    def initialize(cache, ref)
      @cache = cache
      @ref = ref
      @file = nil
      @bytes = 0
      @started = Machine.board_millis
    end

    def part_path
      "#{@cache.mrb_path(@ref['id'])}.part"
    end

    def start(result, bytes)
      picoruby = result.is_a?(Hash) ? result["picoruby"].to_s : ""
      unless !@cache.revision.nil? && picoruby.start_with?(@cache.revision)
        raise "compiled by PicoRuby #{picoruby}, not #{@cache.revision}"
      end
      # The others are deleted to make room once it has all come (kept).
      raise "#{bytes} bytes are more than the cache takes" if bytes > @cache.limit_bytes
      @expected = bytes
      @file = File.open(part_path, "w")
    rescue => e
      fail(e.message)
    end

    def data(bytes)
      return unless @file
      @file.write(bytes)
      @bytes += bytes.bytesize
    rescue => e
      fail(e.message)
    end

    def done
      return unless @file
      @file.close
      @file = nil
      raise "#{@bytes} bytes came, not #{@expected}" unless @bytes == @expected
      path = @cache.mrb_path(@ref["id"])
      File.unlink(path) if File.exist?(path)
      File.rename(part_path, path)
      @cache.kept(@ref, @bytes)
      puts "nui: skill #{@ref['name']} fetched, #{@bytes} bytes in #{Machine.board_millis - @started}ms"
    rescue => e
      fail(e.message)
    end

    def failed(why)
      fail(why)
    end

    private

    # Once: what comes after it is dropped (@file is nil).
    def fail(why)
      return if @failed
      @failed = true
      begin
        @file&.close
      rescue
        nil
      end
      @file = nil
      begin
        File.unlink(part_path) if File.exist?(part_path)
      rescue
        nil
      end
      @cache.failed(@ref, why)
    end
  end
end
