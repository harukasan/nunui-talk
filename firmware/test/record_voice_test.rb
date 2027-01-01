# Runs tools/record-voice.rb against a pseudo terminal that plays the nui's
# side: its shell, PicoModem, and the program it is sent, run on CRuby with a
# stand-in for the microphone.
require "minitest/autorun"
require "pty"
require "io/console"
require "open3"
require "tempfile"
require "tmpdir"
require "zlib"

class RecordVoiceTest < Minitest::Test
  SCRIPT = File.expand_path("../../tools/record-voice.rb", __dir__)

  # What the program needs of the nui. The samples count up, 1 every 16, so a
  # part of the recording tells where it is from.
  STUB = <<~'RUBY'
    module Board
      MIC_CLK = 7
      MIC_DATA = 6
      MIC_GAIN = 4
    end
    class PDMMic
      def initialize(clk:, data:, gain:, buffer_bytes:) = @at = @calls = 0
      def start = self
      def stop = nil
      # Lost sound before the recording starts, and with OVERFLOW in it too.
      def overflowed? = (@asked = @asked.to_i + 1) == 1 || !!ENV["OVERFLOW"]
      def read(bytes)
        return "" if (@calls += 1) % 7 == 0
        # Often less than asked for, as the reader task adds 1024 bytes at a time.
        bytes = 1024 if @calls % 3 == 0 && bytes > 1024
        samples = Array.new(bytes / 2) { |i| (@at + i) / 16 }
        @at += samples.size
        samples.pack("s<*")
      end
    end
    def sleep_ms(ms) = sleep(ms / 1000.0)
    def require(name) = %w[machine nui/board].include?(name) || super
    $stdout.sync = true
  RUBY

  class FakeNui
    attr_reader :files, :lines

    # answer: what the shell prints for a program, instead of running it.
    def initialize(master, spoil: nil, answer: nil, corrupt: false, overflow: false)
      @master = master
      @spoil = spoil
      @answer = answer
      @corrupt = corrupt
      @overflow = overflow
      @files = {}
      @lines = []
    end

    def run
      write("boot\r\nWatchdog disabled\r\n")
      line = +""
      loop do
        case c = take(1)
        when "\x03" then open_shell
        when "\x02" then receive_file
        when "\r"
          command(line)
          line = +""
        else line << c
        end
      end
    rescue Errno::EIO, EOFError, IOError
    end

    private

    def write(text) = @master.write(text)

    # Shows the prompt only when both questions are answered, though the
    # second comes in two parts.
    def open_shell
      write("^C\r\n\e[5n")
      raise "no state" unless take(4) == "\e[0n"
      write("\e[")
      sleep 0.2
      write("6n")
      raise "no size" unless take(9) == "\e[40;250R"
      write("$> ")
    end

    def take(size) = @master.readpartial(size).then { |s| s.bytesize < size ? s + take(size - s.bytesize) : s }

    def command(line)
      line = line.gsub(/\e\[[\d;]*[nR]/, "")
      @lines << line unless line.empty?
      path, *args = line.split
      if @files.key?(path)
        @answer ? write(@answer) : run_program(@files[path], args)
      end
      write("\r\n$> ")
    end

    def run_program(source, args)
      Tempfile.create("program") do |f|
        f.write(STUB, source)
        f.flush
        IO.popen({ "OVERFLOW" => @overflow ? "1" : nil }, [RbConfig.ruby, f.path, *args]) do |out|
          out.each_line.with_index do |text, i|
            text = "#{text[0, 900]}W (123) wifi: a log line\n" if i == @spoil
            write(text.sub("\n", "\r\n"))
          end
        end
      end
    end

    def receive_file
      write("\x06")
      command, payload = receive_frame
      raise "not a FILE_WRITE" unless command == 2
      size = payload.unpack1("N")
      send_frame(0x82, "")
      data = "".b
      while data.bytesize < size
        command, chunk = receive_frame
        raise "not a CHUNK" unless command == 4 && chunk.bytesize <= 480
        data << chunk
        send_frame(0x84, "")
      end
      @files[payload.byteslice(4..)] = data.force_encoding("UTF-8")
      crc = Zlib.crc32(data)
      send_frame(0x8F, [0, @corrupt ? crc ^ 1 : crc].pack("CN"))
      write("[PicoModem] write\r\n$> ")
    end

    def receive_frame
      raise "no STX" unless take(1) == "\x02"
      body = take(take(2).unpack1("n"))
      raise "wrong CRC" unless take(2).unpack1("n") == crc16(body)
      [body.getbyte(0), body.byteslice(1..)]
    end

    def send_frame(command, payload)
      body = [command].pack("C") + payload.b
      write([2, body.bytesize].pack("Cn") + body + [crc16(body)].pack("n"))
    end

    def crc16(data)
      crc = 0xFFFF
      data.each_byte do |byte|
        crc ^= byte << 8
        8.times { crc = crc & 0x8000 != 0 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF }
      end
      crc
    end
  end

  def setup
    @dir = Dir.mktmpdir
    File.write(File.join(@dir, "words.txt"), "# comment\nいち\nに\n\nさん\n")
  end

  def teardown = FileUtils.rm_rf(@dir)

  def record(input, **nui)
    PTY.open do |master, slave|
      slave.raw!
      fake = FakeNui.new(master, **nui)
      thread = Thread.new { fake.run }
      thread.report_on_exception = true
      out, status = Open3.capture2e({ "PORT" => slave.path }, RbConfig.ruby, SCRIPT, "--seconds", "1", "--places", "50cm,1m",
                                    "--phrases", File.join(@dir, "words.txt"), "--out", File.join(@dir, "out"), stdin_data: input)
      sleep 0.1
      thread.kill
      [out.force_encoding("UTF-8"), status, fake]
    end
  end

  def samples(name)
    path = Dir[File.join(@dir, "out/*/", name)].first or flunk "no #{name}"
    wav = File.binread(path)
    assert_equal ["RIFF", wav.bytesize - 8, "WAVEfmt ", 16, 1, 1, 16000, 32000, 2, 16, "data", wav.bytesize - 44], wav.unpack("a4Va8VvvVVvva4V")
    wav.byteslice(44..).unpack("s<*")
  end

  def test_saves_each_phrase_and_the_whole
    # One person: 50cm twice, 1m once.
    out, status, nui = record("だれ か\n\ny\n\n\n\n\n")
    assert status.success?, out
    assert_equal 3, out.scan("3/3  さん").size, out
    # Half a second is thrown away first, so the recording starts at 500.
    assert_equal [500, 1499], samples("だれ_か/50cm-01.wav").minmax
    assert_equal [1500, 2499], samples("だれ_か/50cm-02.wav").minmax
    assert_equal [2500, 3499], samples("だれ_か/1m-03.wav").minmax
    assert_equal 48000, samples("だれ_か/1m.wav").size
    assert_equal ["/home/record_voice.rb 3"] * 3 + ["reboot"], nui.lines
    refute_includes out, "とぎれた"
    assert_equal 1, Dir[File.join(@dir, "out/*.tar.gz")].size
  end

  def test_goes_on_to_the_next_person_only_when_asked
    # The first person's last recording again (in full width), then another
    # person, whose Enter at the end ends it: what follows is not read.
    out, status, nui = record("a\n\n\n\nｙ\n\nx\nn\nb\n\n\n\n\nc\n")
    assert status.success?, out
    assert_equal %w[a b], Dir[File.join(@dir, "out/*/*/")].map { File.basename(_1) }.sort
    assert_equal ["/home/record_voice.rb 3"] * 5 + ["reboot"], nui.lines
  end

  def test_asks_to_record_again_when_the_nui_lost_sound
    lost = "おとが ぬけて しまったよ"
    out, status = record("a\n\n\n\n\n", overflow: true)
    assert status.success?, out
    assert_equal 2, out.scan(lost).size
    out, = record("a\n\n\n\n\n")
    refute_includes out, lost
  end

  def test_a_name_given_again_keeps_the_first_voice
    out, status = record("a\n\n\n\nn\na\n\n\n\n\n")
    assert status.success?, out
    assert_equal %w[a a-2], Dir[File.join(@dir, "out/*/*/")].map { File.basename(_1) }.sort
    assert_equal 48000, samples("a/1m.wav").size
    assert_equal 48000, samples("a-2/1m.wav").size
  end

  def test_keys_pressed_while_recording_answer_nothing
    PTY.open do |master, slave|
      slave.raw!
      thread = Thread.new { FakeNui.new(master).run }
      command = [RbConfig.ruby, SCRIPT, "--seconds", "1", "--places", "1m", "--phrases", File.join(@dir, "words.txt"), "--out", File.join(@dir, "out")]
      PTY.spawn({ "PORT" => slave.path }, *command) do |output, input, pid|
        read_until(output, "なまえ")
        input.puts "a"
        read_until(output, "おしてね")
        input.puts
        read_until(output, "3/3")
        input.puts
        read_until(output, "これで おしまい？")
        sleep 0.5
        assert_nil Process.waitpid(pid, Process::WNOHANG)
        input.puts
        read_until(output, "おしまい。ぬいは")
      end
      thread.kill
    end
  end

  def read_until(output, text)
    seen = +""
    deadline = Time.now + 15
    until seen.include?(text)
      flunk "no #{text}: #{seen}" if Time.now > deadline
      seen << output.readpartial(4096).force_encoding("UTF-8") if output.wait_readable(0.2)
    end
  end

  def test_silence_takes_the_place_of_a_cut_piece
    # Pieces have different lengths. Whichever is cut, what follows stays.
    out, status = record("a\n\n\n\n\n", spoil: 6)
    assert status.success?, out
    assert_match(/とぎれた ところが、ぜんぶで 0\.[01]びょう/, out)
    whole = samples("a/50cm.wav")
    assert_equal 48000, whole.size
    lost = whole.each_index.select { |i| whole[i] != (8000 + i) / 16 }
    assert_includes [512, 1600], lost.size
    assert_equal lost.size - 1, lost.last - lost.first
  end

  def test_children_can_read_what_is_shown
    out, status = record("a\n\n\n\n\n")
    assert status.success?, out
    refute_match(/\p{Han}/, out)
    source = File.read(SCRIPT, encoding: "UTF-8")
    refute_match(/\p{Han}/, source[/PHRASES = \[.*?\]/m])
    refute_match(/\p{Han}/, source[/PASSAGES = \[.*?\]/m])
  end

  # Without the nui: with it, the passages would take as long as they are read.
  def test_passages_follow_the_phrases_with_a_length_of_their_own
    code = <<~'RUBY'
      source = File.read(ARGV[0], encoding: "UTF-8")
      eval(source[/\A.*?^end$/m])
      sound = RecordVoice::Sound.new((0...24).map { |second| [second * 100] * 16000 }.flatten.pack("s<*"))
      recorder = Struct.new(:sound, :missing) do
        def overflowed? = false
        def record(seconds)
          abort "wrong length: #{seconds}" unless seconds == 24
          [0, 1, 3.9, 4, 24].each { |at| puts "at #{at}"; yield at }
          sound
        end
      end.new(sound, 0)
      RecordVoice::Session.new(recorder, folder: ARGV[1], phrases: %w[a b], passages: %w[long], places: %w[1m], seconds: 2).run
    RUBY
    out, status = Open3.capture2e(RbConfig.ruby, "-e", code, SCRIPT, File.join(@dir, "out/x"), stdin_data: "a\n\n\n")
    assert status.success?, out
    assert_match(/at 3\.9\n   2\/3  b\nat 4\n   3\/3  long\n/, out)
    assert_equal [200, 300], samples("a/1m-02.wav").minmax
    assert_equal [400, 2300], samples("a/1m-03.wav").minmax
  end

  def test_says_what_the_nui_could_not_do
    out, status, nui = record("a\n\n", answer: "undefined method 'x' (NoMethodError)\r\n")
    refute status.success?
    assert_includes out, "ぬいで こえを とれなかったよ: undefined method 'x' (NoMethodError)"
    # The nui goes back to talking.
    assert_equal "reboot", nui.lines.last
  end

  def test_stops_when_the_program_did_not_arrive_whole
    out, status, nui = record("a\n\n", corrupt: true)
    refute status.success?
    assert_includes out, "ぬいの じゅんびが できなかったよ"
    assert_equal ["reboot"], nui.lines
  end
end
