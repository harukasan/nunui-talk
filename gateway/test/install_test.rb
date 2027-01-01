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
  TRAY = "tray/nunui-gateway-tray"
  TRAY_UNIT = "systemd/nunui-gateway-tray.service"

  def setup
    @dir = Dir.mktmpdir
    @home = path("home")
    FileUtils.mkdir_p [@home, path("bin"), path("picoruby"), path("gateway/systemd"), path("gateway/tray")]
    FileUtils.cp File.join(GATEWAY, "Rakefile"), path("gateway")
    [UNIT, TRAY, TRAY_UNIT].each { |name| FileUtils.cp File.join(GATEWAY, name), path("gateway/#{name}") }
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

  def install(task = "install", xdg_config_home: nil)
    env = { "HOME" => @home, "XDG_CONFIG_HOME" => xdg_config_home, "PICORUBY" => path("picoruby"),
            "PATH" => "#{path("bin")}:#{ENV["PATH"]}" }
    # Not the rake of PATH, which is the stand-in.
    out, status = Open3.capture2e(env, RbConfig.ruby, "-rrake", "-e", "Rake.application.run(ARGV)", task,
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

  def test_puts_the_tray_and_its_service_and_starts_it
    install("install_tray")
    program = File.join(@home, ".local/bin/nunui-gateway-tray")
    assert_equal File.read(File.join(GATEWAY, TRAY)), File.read(program)
    assert File.executable?(program)
    assert_equal File.read(File.join(GATEWAY, TRAY_UNIT)),
                 File.read(File.join(@home, ".config/systemd/user/nunui-gateway-tray.service"))
    assert_equal ["--user daemon-reload", "--user enable nunui-gateway-tray", "--user restart nunui-gateway-tray"],
                 File.readlines(path("systemctl.log"), chomp: true)
    # The gateway itself goes on as it is.
    refute File.exist?(File.join(@home, ".local/bin/nunui-gateway"))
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
