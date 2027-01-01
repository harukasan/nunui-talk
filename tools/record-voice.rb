#!/usr/bin/env ruby
# Records people's voices with the nui's own microphone over USB, with the
# firmware as it is: shows one phrase after another to read to the nui, and
# writes a WAV for each. Needs only Ruby (macOS or Linux), no gems.
#
#   tools/record-voice.rb
#   PORT=/dev/ttyACM0 tools/record-voice.rb --seconds 4 --phrases words.txt --places 30cm,2m
#
# It opens the nui's shell with Ctrl-C, sends the program after __END__ to
# /home/record_voice.rb with PicoModem and runs it there. The nui compiles it
# itself, so it does not depend on the version of PicoRuby. At the end the nui
# is restarted. Close `rake monitor` first: only one program can use the port.
#
# The voices are written outside the repository (~/nunui-voices). Never commit them.
require "fileutils"
require "io/console"
require "optparse"
require "zlib"

module RecordVoice
  RATE = 16000
  REMOTE = "/home/record_voice.rb"
  # Children read these too: only kana, with spaces between the words, here and
  # in what is shown while recording. The wake word comes again and again, as it
  # is said a little differently each time.
  PHRASES = [
    "ぬぬい、きいて",
    "いま なんじ",
    "あしたの てんきは",
    "ペンライトを あかく して",
    "ぬぬい、きいて",
    "ペンライトを カラフルに ひからせて",
    "ピコルビーに ついて おしえて",
    "さいきん ちょっと さむいね",
    "きょうは こうえんに いって きたよ",
    "ぬぬい、きいて",
    "おすすめの うわぎを おしえて",
    "このまえ はなした こと おぼえてる",
    "きばんの はんだづけが むずかしい",
    "ぬぬい、きいて",
    "ありがとう",
    "もう いっかい いって",
    "ちょっと しずかに してて",
    "ありがとう、また あとでね",
    "ぬぬい、きいて",
    "トナカイ",
    "こんにちは",
    "りんご",
    "ぬぬい、きいて"
  ].freeze
  # Read in one go after the phrases, as people talk to the nui: a voice
  # reading one short sentence at a time differs from that.
  PASSAGE_SECONDS = 20
  PASSAGES = [
    "きょうは おひるごはんを たべてから、ちょっと さんぽに いって きたんだけど、おもったより かぜが つめたくて、すぐに かえって きちゃった。それで、あったかい おちゃを いれて、いま やっと ひといき ついた ところ なんだよね。",
    "あのね、あたらしい わざを つくって ほしいんだけど、あたまを いっかい たたいたら ペンライトが あおく ひかって、にかい たたいたら あかく ひかる ように して、さいごに 「できたよ」って うれしそうに いって ほしいな。",
    "ばんごはんを なにに するか、まだ きめて ないんだけど、さむいから おなべが いいかなと おもってて。でも、れいぞうこに はくさいが なかった きが するから、かいものに いくか、カレーに するか まよってるんだよね。",
    "こんどの おやすみは、てんきが よかったら、みんなで ちょっと とおくの こうえんまで いって、おべんとうを たべようと おもってるんだ。もし あめだったら、いえで のんびり えいがでも みようかな。ぬぬいは どっちが いいと おもう？"
  ].freeze

  class Error < StandardError; end

  # The nui's USB serial port. Opening it may reset the nui (on macOS it does),
  # and then the port goes away for a moment: it is opened again.
  class Port
    LOST = [EOFError, Errno::EIO, Errno::ENXIO, Errno::ENODEV, Errno::EBADF].freeze

    def initialize(path)
      @path = path
      open
    end

    def write(bytes)
      bytes = bytes.b
      bytes = bytes.byteslice(@io.syswrite(bytes)..) until bytes.empty?
    rescue *LOST
      raise Error, "ぬいと つながらなく なったよ。USBケーブルを さしなおして、もう いちど はじめてね。"
    end

    # What has come within the seconds, "" if nothing.
    def read(seconds = 0.05, max = 65536)
      return "".b unless @io.wait_readable(seconds)
      data = @io.read_nonblock(max, exception: false)
      raise EOFError if data.nil?
      data == :wait_readable ? "".b : data
    rescue *LOST
      reopen
      "".b
    end

    private

    def open
      @io = File.open(@path, File::RDWR | File::NOCTTY | File::NONBLOCK)
      @io.binmode
      system("stty", "115200", "raw", "-echo", in: @io, err: File::NULL) or raise Error, "#{@path}はシリアルポートではありません。"
    rescue Errno::EACCES, Errno::EBUSY, Errno::ENOENT => e
      raise Error, "#{@path}を開けませんでした（#{e.message}）。ほかのプログラムが使っていないか確かめてください。"
    end

    def reopen
      @io.close
      20.times do
        sleep 0.5
        begin
          return open
        rescue Error, *LOST
          next
        end
      end
      raise Error, "ぬいと つながらなく なったよ。USBケーブルを さしなおして、もう いちど はじめてね。"
    end
  end

  # The nui's shell, and PicoModem to send it a file (picoruby-picomodem).
  class Shell
    STX = 0x02
    ACK = 0x06
    FILE_WRITE = 0x02
    CHUNK = 0x04
    FILE_ACK = 0x82
    CHUNK_ACK = 0x84
    DONE_ACK = 0x8F
    CHUNK_SIZE = 480

    def initialize(port)
      @port = port
      @unanswered = "".b
    end

    # A nui that has just been reset has to start first; one that was running
    # says nothing, and Ctrl-C opens its shell.
    def enter
      wait_for(/Watchdog disabled|\$>/, 25)
      quiet(1.0)
      @port.write("\x03")
      wait_for(/\$>/, 30) or raise Error, "ぬいの じゅんびが できなかったよ。USBケーブルを さしなおして、もう いちど はじめてね。"
      quiet(0.8)
      # The first line after Ctrl-C can be swallowed.
      run("")
      quiet(0.8)
    end

    def run(line) = @port.write("#{line}\r")

    def interrupt = @port.write("\x03")

    ANSWERS = { "\e[5n" => "\e[0n", "\e[6n" => "\e[40;250R" }.freeze

    # Reads, and answers what the shell asks the terminal: its state and size.
    def read
      data = @port.read
      # A question can come in two reads: its beginning waits for the rest.
      @unanswered << data
      @unanswered.scan(/\e\[[56]n/n) { |question| @port.write(ANSWERS.fetch(question)) }
      @unanswered = @unanswered[/\e(\[[56]?)?\z/n] || "".b
      data
    end

    # Reads until nothing comes for the seconds.
    def quiet(seconds)
      last = now
      last = now unless read.empty? while now - last < seconds
    end

    # Yields each line without escapes until the block returns true. False
    # when that does not happen within the seconds.
    def each_line_until(seconds)
      rest = "".b
      deadline = now + seconds
      while now < deadline
        rest << read
        while (line = rest.slice!(/\A[^\n]*\n/n))
          return true if yield line.gsub(/\e\[[0-9;?]*[A-Za-z]/n, "").strip
        end
      end
      false
    end

    def put(data, remote)
      quiet(0.3)
      @port.write([STX].pack("C"))
      deadline = now + 5
      until @port.read(0.05, 1) == [ACK].pack("C")
        not_sent if now > deadline
      end
      # The shell reads its first frame a moment after the ACK.
      sleep 0.2
      send_frame(FILE_WRITE, [data.bytesize].pack("N") + remote.b)
      receive_frame(FILE_ACK)
      0.step(data.bytesize - 1, CHUNK_SIZE) do |at|
        send_frame(CHUNK, data.byteslice(at, CHUNK_SIZE))
        receive_frame(CHUNK_ACK)
      end
      status, crc = receive_frame(DONE_ACK).unpack("CN")
      not_sent unless status == 0 && crc == Zlib.crc32(data)
      sleep 0.4
      quiet(0.5)
    end

    private

    def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    def not_sent = raise(Error, "ぬいの じゅんびが できなかったよ。もう いちど はじめてね。")

    def wait_for(pattern, seconds)
      seen = "".b
      deadline = now + seconds
      seen << read until seen.match?(pattern) || now > deadline
      seen.match?(pattern)
    end

    def send_frame(command, payload)
      body = [command].pack("C") + payload.b
      @port.write([STX, body.bytesize].pack("Cn") + body + [crc16(body)].pack("n"))
    end

    def receive_frame(expected)
      nil until exactly(1).ord == STX
      size = exactly(2).unpack1("n")
      body = exactly(size)
      not_sent unless exactly(2).unpack1("n") == crc16(body) && body.getbyte(0) == expected
      body.byteslice(1..)
    end

    def exactly(size)
      data = "".b
      deadline = now + 5
      while data.bytesize < size
        not_sent if now > deadline
        data << @port.read(0.05, size - data.bytesize)
      end
      data
    end

    # CRC-16/CCITT-FALSE
    def crc16(data)
      data.each_byte.reduce(0xFFFF) do |crc, byte|
        crc ^= byte << 8
        8.times { crc = (crc[15] == 1 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF }
        crc
      end
    end
  end

  # 16-bit mono sound.
  class Sound
    BYTES_PER_SECOND = RATE * 2

    def initialize(pcm = "".b)
      @pcm = pcm
    end

    # Puts a piece at its place, with silence for what is missing before it.
    # Returns how many bytes were missing.
    def put(at, piece)
      missing = at - @pcm.bytesize
      return 0 if missing < 0
      @pcm << "\0".b * missing << piece
      missing
    end

    def seconds = @pcm.bytesize.fdiv(BYTES_PER_SECOND)

    def part(from, seconds)
      Sound.new(@pcm.byteslice((from * RATE).round * 2, (seconds * RATE).round * 2) || "".b)
    end

    def peak = @pcm.unpack("s<*").map(&:abs).max || 0

    def save(path)
      header = ["RIFF", 36 + @pcm.bytesize, "WAVE", "fmt ", 16, 1, 1, RATE, BYTES_PER_SECOND, 2, 16, "data", @pcm.bytesize]
      File.binwrite(path, header.pack("a4Va4a4VvvVVvva4V") + @pcm)
    end
  end

  # The program after __END__, on the nui.
  class Recorder
    # Seconds of the last recording that did not arrive.
    attr_reader :missing

    # Whether the nui itself lost sound in the last recording, nobody knows
    # where: the phrases after it are out of place.
    def overflowed? = @overflowed

    def initialize(shell)
      @shell = shell
    end

    def install = @shell.put(DATA.read.b, REMOTE)

    # Records the seconds. Yields the seconds so far, first 0 once it listens.
    def record(seconds)
      missing = 0
      @overflowed = false
      sound = Sound.new
      @shell.run("#{REMOTE} #{seconds}")
      done = @shell.each_line_until(seconds + 30) do |line|
        case line
        when "READY" then yield 0
        when "OVERFLOWED" then @overflowed = true
        when %r{\AP(\d+):([A-Za-z0-9+/]+=*)\z}n
          # A log line can cut a piece anywhere. The next one tells its own
          # place, so what is lost does not move the phrases after it.
          at, piece = $1.to_i, decode($2)
          if piece && at + piece.bytesize <= seconds * Sound::BYTES_PER_SECOND
            missing += sound.put(at, piece)
            yield sound.seconds
          end
        when /\([\w:]*Error\)\z|\Ausage:/n
          raise Error, "ぬいで こえを とれなかったよ: #{line.dup.force_encoding("UTF-8").scrub}"
        end
        line == "BYE"
      end
      raise Error, "とちゅうで とまったよ。もう いちど はじめてね。" unless done
      @shell.quiet(0.5)
      missing += sound.put(seconds * Sound::BYTES_PER_SECOND, "".b)
      @missing = missing.fdiv(Sound::BYTES_PER_SECOND)
      sound
    end

    private

    # nil if it was cut within a sample.
    def decode(text)
      piece = text.unpack1("m0")
      piece if piece.bytesize.even?
    rescue ArgumentError
      nil
    end
  end

  # Asks who speaks, shows the phrases and saves what was said.
  class Session
    QUIET_PEAK = 500

    def initialize(recorder, folder:, phrases:, places:, seconds:, passages: [])
      @recorder = recorder
      @folder = folder
      @phrases = phrases + passages
      @places = places
      @seconds = seconds
      @passages = passages
      # Where each one starts in the recording, and at last the end.
      lengths = [seconds] * phrases.size + [PASSAGE_SECONDS] * passages.size
      @starts = lengths.reduce([0]) { |starts, length| starts << starts.last + length }
    end

    def run
      while (name = ask("\nはなす ひとの なまえ（やめる ときは、なにも いれずに Enterキー）: "))
        folder = new_folder(name.gsub(/[^\p{Word}-]/, "_"))
        @places[..-2].each do |place|
          record_until_good(folder, place, "つぎへ すすむ？（すすむ ときは Enterキー、やりなおす ときは y）: ", "y")
        end
        # Enter alone ends here, without asking for a name again.
        question = "これで おしまい？（おしまいは Enterキー、やりなおす ときは y、つぎの ひとも とる ときは n）: "
        break unless record_until_good(folder, @places.last, question, "y", "n") == "n"
      end
    end

    private

    # A name given again gets a folder of its own (a-2), to keep the voice in
    # the first one.
    def new_folder(name)
      path = File.join(@folder, name)
      number = 1
      path = File.join(@folder, "#{name}-#{number += 1}") while File.exist?(path)
      FileUtils.mkdir_p(path)
      path
    end

    # Records again while the answer is y. Returns the other answer.
    def record_until_good(folder, place, question, *keys)
      loop do
        record(folder, place)
        answer = choose(question, *keys)
        return answer unless answer == "y"
      end
    end

    # One of the keys, or nil for Enter alone. Asks again for anything else.
    def choose(question, *keys)
      loop do
        # Japanese input may be on: ｙ, and ん for n.
        answer = ask(question)&.unicode_normalize(:nfkc)&.downcase&.sub("ん", "n")
        return answer if answer.nil? || keys.include?(answer)
      end
    end

    # The answer, or nil if it is empty.
    def ask(question)
      # Keys pressed while recording are not an answer to this.
      $stdin.iflush if $stdin.tty?
      print question
      answer = $stdin.gets&.strip
      answer unless answer.nil? || answer.empty?
    end

    def record(folder, place)
      far = place.sub(/cm\z/, "センチ").sub(/m\z/, "メートル")
      puts "\n【#{far}】ぬいから #{far}くらい はなれてね。"
      puts "がめんに でる ことばを、いつもの こえで、ぬいに むかって よんでね。"
      puts "ことばは #{@phrases.size}こ。#{@seconds}びょうごとに、つぎの ことばが でるよ。"
      puts "さいごの #{@passages.size}こは ながい ぶん。#{PASSAGE_SECONDS}びょう あるから、ぬいに はなしかける ように、つなげて よんでね。" unless @passages.empty?
      puts "まちがえても だいじょうぶ。そのまま つづけてね。"
      puts "さいしょの ことば: 「#{@phrases.first}」"
      ask("じゅんびが できたら、Enterキーを おしてね。")
      shown = 0
      sound = @recorder.record(@starts.last) do |elapsed|
        while shown < @phrases.size && elapsed >= @starts[shown]
          puts format("  %2d/%d  %s", shown + 1, @phrases.size, @phrases[shown])
          shown += 1
        end
      end
      save(folder, place, sound)
    end

    def save(folder, place, sound)
      sound.save(File.join(folder, "#{place}.wav"))
      quiet = @phrases.each_index.select do |i|
        part = sound.part(@starts[i], @starts[i + 1] - @starts[i])
        part.save(File.join(folder, format("%s-%02d.wav", place, i + 1)))
        part.peak < QUIET_PEAK
      end
      puts "おつかれさま。こえを とれたよ。"
      puts "  でも、とちゅうの おとが ぬけて しまったよ。y を おして、やりなおしてね。" if @recorder.overflowed?
      puts format("  おとが とぎれた ところが、ぜんぶで %.1fびょう あるよ。1びょうより ながい ときは、やりなおしてね。", @recorder.missing) if @recorder.missing > 0
      puts "  こえが とても ちいさい ことば: #{quiet.map { _1 + 1 }.join(", ")}ばん。おおい ときは、やりなおしてね。" unless quiet.empty?
    end
  end

  module_function

  def find_port
    ports = Dir["/dev/serial/by-id/*Espressif*"]
    ports = Dir["/dev/cu.usbmodem*", "/dev/ttyACM*"] if ports.empty?
    raise Error, "ぬいが みつからないよ。USBケーブルで つないでね。" if ports.empty?
    return ports.first if ports.one?
    # Another board must not be taken for the nui.
    puts "2つ いじょう つながって いるよ。ぬいを えらんでね。"
    ports.sort!.each.with_index(1) { |port, i| puts "  #{i}: #{port}" }
    loop do
      print "ばんごう: "
      answer = $stdin.gets or raise Error, "ぬいを えらべなかったよ。"
      number = answer.to_i
      return ports[number - 1] if number.between?(1, ports.size)
    end
  end

  def main(argv)
    seconds = 5
    places = %w[50cm 1m]
    phrases = PHRASES
    passages = PASSAGES
    out = File.join(Dir.home, "nunui-voices")
    OptionParser.new do |o|
      o.banner = "使いかた: tools/record-voice.rb [オプション]（ぬいのポートは環境変数PORTでも選べます）"
      o.on("--seconds N", Integer, "1つの文の秒数（既定5）") { seconds = _1 }
      o.on("--places A,B", Array, "ぬいからの距離（既定50cm,1m）") { places = _1 }
      o.on("--phrases FILE", "読む文を1行に1つ書いたファイル（長い文章は読まない）") do |file|
        passages = []
        phrases = File.readlines(file, chomp: true, encoding: "UTF-8").reject { _1.empty? || _1.start_with?("#") }
      end
      o.on("--out DIR", "保存先のフォルダー（既定~/nunui-voices）") { out = _1 }
    end.parse!(argv)
    raise Error, "--secondsは1から20までにしてください。" unless seconds.between?(1, 20)
    raise Error, "読む文がありません。" if phrases.empty?

    port = ENV["PORT"] || find_port
    puts "ぬい（#{port}）の じゅんびを しているよ。30びょうくらい まってね。"
    shell = Shell.new(Port.new(port))
    shell.enter
    folder = File.join(out, Time.now.strftime("%Y%m%d-%H%M%S"))
    finished = false
    begin
      recorder = Recorder.new(shell)
      recorder.install
      puts "じゅんびが できたよ。"
      Session.new(recorder, folder:, phrases:, places:, seconds:, passages:).run
      finished = true
    rescue Interrupt
      puts "\nとちゅうで やめたよ。"
    ensure
      pack(folder, phrases + passages) if File.exist?(folder)
      restart(shell, running: !finished)
    end
  end

  def pack(folder, phrases)
    File.write(File.join(folder, "phrases.txt"), phrases.join("\n") + "\n")
    puts "とった こえ: #{folder}"
    puts "まとめた ファイル: #{folder}.tar.gz" if system("tar", "czf", "#{folder}.tar.gz", "-C", File.dirname(folder), File.basename(folder))
  end

  # The nui cannot talk while its shell is open.
  def restart(shell, running:)
    if running
      shell.interrupt
      shell.quiet(1.0)
      shell.run("")
      shell.quiet(0.8)
    end
    shell.run("reboot")
    puts "おしまい。ぬいは、すこし まつと いつもの ように はなせるよ。"
  rescue Error
    puts "ぬいの USBケーブルを ぬいて、もう いちど さしてね。"
  end
end

begin
  $stdout.sync = true
  $stdin.set_encoding("UTF-8")
  RecordVoice.main(ARGV)
rescue RecordVoice::Error, OptionParser::ParseError, SystemCallError => e
  abort e.message
rescue Interrupt
  abort "\nとちゅうで やめたよ。"
end

__END__
# Runs on the nui, sent by tools/record-voice.rb: streams the microphone as
# base64 lines for the given seconds, each with the place of its first byte
# ("P3200:..."). The nui says nothing meanwhile.
require "machine"
require "nui/board"

seconds = ARGV[0].to_i
if seconds <= 0
  puts "usage: record_voice.rb SECONDS"
else
  mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN, buffer_bytes: 160000).start
  # The first half second has the start of the microphone in it.
  left = 16000
  while left > 0
    chunk = mic.read(left < 3200 ? left : 3200)
    sleep_ms(5) if chunk.bytesize == 0
    left -= chunk.bytesize
  end
  # Only what is lost from here on counts: asking clears it.
  mic.overflowed?
  puts "READY"
  at = 0
  total = seconds * 32000
  while at < total
    # A read gives what there is, up to 0.1s.
    left = total - at
    chunk = mic.read(left < 3200 ? left : 3200)
    if chunk.bytesize == 0
      sleep_ms(5)
    else
      puts "P#{at}:" + [chunk].pack("m0")
      at += chunk.bytesize
    end
  end
  puts "OVERFLOWED" if mic.overflowed?
  mic.stop
  puts "BYE"
end
