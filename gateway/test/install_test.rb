# Runs `rake install` in a copy of gateway/ and with a home of its own. The build
# and systemctl are stand-ins, which log how they were called.
require "minitest/autorun"
require "fileutils"
require "open3"
require "rbconfig"
require "tmpdir"

class InstallTest < Minitest::Test
  GATEWAY = File.expand_path("..", __dir__)
  UNIT = "systemd/nunui-gateway.service"

  def setup
    @dir = Dir.mktmpdir
    @home = path("home")
    FileUtils.mkdir_p [@home, path("bin"), path("picoruby"), path("gateway/systemd")]
    FileUtils.cp File.join(GATEWAY, "Rakefile"), path("gateway")
    FileUtils.cp File.join(GATEWAY, UNIT), path("gateway/#{UNIT}")
    # What `rake host` runs in PicoRuby.
    command "rake", <<~SH
      mkdir -p "#{path("gateway/build/host/bin")}"
      cp "#{path("program")}" "#{path("gateway/build/host/bin/nunui-gateway")}"
    SH
    command "systemctl", %(echo "$@" >> "#{path("systemctl.log")}")
    File.write(path("program"), "first")
  end

  def teardown
    FileUtils.rm_rf @dir
  end

  def path(name) = File.join(@dir, name)

  def command(name, script)
    File.write(path("bin/#{name}"), "#!/bin/sh\nset -e\n#{script}")
    File.chmod(0o755, path("bin/#{name}"))
  end

  def install(xdg_config_home: nil)
    env = { "HOME" => @home, "XDG_CONFIG_HOME" => xdg_config_home, "PICORUBY" => path("picoruby"),
            "PATH" => "#{path("bin")}:#{ENV["PATH"]}" }
    # Not the rake of PATH, which is the stand-in.
    out, status = Open3.capture2e(env, RbConfig.ruby, "-rrake", "-e", "Rake.application.run(ARGV)", "install",
                                  chdir: path("gateway"))
    assert status.success?, out
  end

  def test_puts_the_program_and_the_service_and_starts_it
    install
    program = File.join(@home, ".local/bin/nunui-gateway")
    assert_equal "first", File.read(program)
    assert File.executable?(program)
    assert_equal File.read(File.join(GATEWAY, UNIT)),
                 File.read(File.join(@home, ".config/systemd/user/nunui-gateway.service"))
    assert_equal ["--user daemon-reload", "--user enable nunui-gateway", "--user restart nunui-gateway"],
                 File.readlines(path("systemctl.log"), chomp: true)
  end

  def test_puts_the_service_into_xdg_config_home
    install(xdg_config_home: path("xdg"))
    assert File.exist?(path("xdg/systemd/user/nunui-gateway.service"))
    refute File.exist?(File.join(@home, ".config"))
  end

  def test_an_update_replaces_the_program_and_keeps_the_settings
    config = File.join(@home, ".config/nunui-gateway/config.json")
    FileUtils.mkdir_p File.dirname(config)
    File.write(config, "{}")
    install
    File.write(path("program"), "second")
    install
    assert_equal "second", File.read(File.join(@home, ".local/bin/nunui-gateway"))
    assert_equal "{}", File.read(config)
  end
end
