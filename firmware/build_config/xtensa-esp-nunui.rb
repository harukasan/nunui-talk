# Copied from R2P2-ESP32/components/picoruby-esp32/build_config/xtensa-esp-picoruby.rb.
# Changes for nunui are marked with "nunui:".
MRuby::CrossBuild.new('esp32-picoruby') do |conf|
  conf.toolchain('gcc')

  conf.cc.command = "xtensa-#{ENV['CONFIG_IDF_TARGET']}-elf-gcc"
  conf.linker.command = "xtensa-#{ENV['CONFIG_IDF_TARGET']}-elf-ld"
  conf.archiver.command = "xtensa-#{ENV['CONFIG_IDF_TARGET']}-elf-ar"

  conf.cc.host_command = 'gcc'
  conf.cc.flags << '-Wall'
  conf.cc.flags << '-Wno-format'
  conf.cc.flags << '-Wno-unused-function'
  conf.cc.flags << '-Wno-maybe-uninitialized'
  conf.cc.flags << '-mlongcalls'

  conf.cc.defines << 'MRB_TICK_UNIT=10'
  conf.cc.defines << 'MRB_TIMESLICE_TICK_COUNT=1'
  conf.cc.defines << 'MRBC_CONVERT_CRLF=1'
  conf.cc.defines << 'MRB_UTF8_STRING'
  conf.cc.defines << 'MRB_INT64'
  conf.cc.defines << 'MRB_NO_BOXING'
  conf.cc.defines << 'MRB_32BIT'
  conf.cc.defines << 'PICORB_ALLOC_ESTALLOC'
  conf.cc.defines << 'PICORB_ALLOC_ALIGN=8'
  conf.cc.defines << 'USE_FAT_FLASH_DISK'
  conf.cc.defines << 'NDEBUG'
  conf.cc.defines << "PICORB_PLATFORM_ESP32"
  conf.cc.defines << "MRC_PRISM_ARENA_BLOCK=2048"
  conf.cc.defines << "USE_WIFI" if ENV['USE_WIFI']

  if ENV['PICORB_DEBUG']
    conf.cc.defines << 'ESTALLOC_DEBUG'
    conf.enable_debug
  end

  conf.picoruby
  conf.gembox 'minimum'
  conf.gembox 'core'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-kernel-ext'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-string-ext'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-array-ext'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-objectspace'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-metaprog'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-error'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-sprintf'
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-math'
  conf.gem core: 'picoruby-esp32'
  conf.gem core: "picoruby-shell"
  conf.gem core: "picoruby-picoline"
  conf.gem core: "picoruby-vim" # nunui: to edit files on the device

  # stdlib
  conf.gem core: 'picoruby-rng'
  conf.gem core: 'picoruby-base64'
  conf.gem core: 'picoruby-yaml'
  conf.gem core: 'picoruby-json' # nunui: parse replies from the server
  conf.gem gemdir: '../mrbgems/picoruby-pdm-mic' # nunui: microphone
  conf.gem gemdir: '../mrbgems/picoruby-nunui-pad' # nunui: touch and voltage of the palm pads
  conf.gem gemdir: '../mrbgems/picoruby-nunui-equip' # nunui: the lightstick on LINE_R
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wake-word' # nunui: wake word in the microphone's samples

  # peripherals
  conf.gem core: 'picoruby-gpio'
  conf.gem core: 'picoruby-i2c'
  # conf.gem core: 'picoruby-spi' # nunui: not used, and it takes Ruby heap at boot
  conf.gem core: 'picoruby-adc'
  conf.gem core: 'picoruby-uart' # nunui: the ATMC071 speech synthesizer
  conf.gem core: 'picoruby-pwm'
  conf.gem core: 'picoruby-irq'

  # others
  # conf.gem core: 'picoruby-rmt' # nunui: not used, and it takes Ruby heap at boot
  conf.gem core: 'picoruby-mbedtls'
  conf.gem core: 'picoruby-socket'
  conf.gem core: 'picoruby-network'
  # conf.gem core: 'picoruby-net-mqtt' # nunui: not used, and it takes Ruby heap at boot
  # nunui: net-ntp's dependency points to a path that does not exist, and net-mqtt
  # used to load mruby-pack first. Load it here instead.
  conf.gem gemdir: '../R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-pack'
  conf.gem core: 'picoruby-net-ntp'
  conf.gem core: 'picoruby-net-websocket' # nunui: /v1/live, which hears the end of the speech
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wsmask' # nunui: masks the WebSocket frames in C
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wifi-power' # nunui: keeps the Wi-Fi awake while talking
  conf.gem gemdir: '../mrbgems/picoruby-nunui-espnow' # nunui: relays the voice to the booth unit
  # conf.gem core: 'picoruby-adafruit_sk6812' # nunui: not used, and it takes Ruby heap at boot
end
