# Copied from R2P2-ESP32/components/picoruby-esp32/build_config/xtensa-esp-picoruby.rb.
# Changes for nunui are marked with "nunui:".
MRuby::CrossBuild.new('esp32-picoruby') do |conf|
  conf.toolchain('gcc')

  conf.cc.command = "xtensa-#{ENV.fetch('CONFIG_IDF_TARGET', nil)}-elf-gcc"
  conf.linker.command = "xtensa-#{ENV.fetch('CONFIG_IDF_TARGET', nil)}-elf-ld"
  conf.archiver.command = "xtensa-#{ENV.fetch('CONFIG_IDF_TARGET', nil)}-elf-ar"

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
  # 32-bit word boxing: mrb_value is 4 bytes. An Integer past 31 bits is a
  # heap RInteger, and one past mrb_int is a Bignum from mruby-bigint.
  # Must match the definitions in R2P2-ESP32/components/picoruby-esp32/CMakeLists.txt.
  conf.cc.defines << 'MRB_INT32'
  conf.cc.defines << 'MRB_WORD_BOXING'
  conf.cc.defines << 'MRB_32BIT'
  conf.cc.defines << 'PICORB_ALLOC_ESTALLOC'
  conf.cc.defines << 'PICORB_ALLOC_ALIGN=8'
  conf.cc.defines << 'USE_FAT_FLASH_DISK'
  conf.cc.defines << 'NDEBUG'
  conf.cc.defines << "PICORB_PLATFORM_ESP32"
  conf.cc.defines << 'PM_ARENA_INITIAL_SIZE=2048'
  conf.cc.defines << 'PM_CONSTANT_POOL_MIN_CAPACITY=128'
  # nunui: picoruby-regexp runs a pattern with a backreference on a backtracker,
  # which holds every other task up while it runs. Keep its stack under 48KB
  # and make it give up after a million steps, as PicoRuby does on the RP2350
  # (the defaults are 12MB and ten million).
  conf.cc.defines << 'REGEX_BT_MAX_STACK=4096'
  conf.cc.defines << 'REGEX_BT_MAX_STEPS=1000000'
  conf.cc.defines << "USE_WIFI" if ENV['USE_WIFI']

  if ENV['PICORB_DEBUG']
    conf.cc.defines << 'ESTALLOC_DEBUG'
    conf.enable_debug
  end

  conf.picoruby
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-bigint'
  conf.gembox 'minimum'
  conf.gembox 'core'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-kernel-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-string-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-array-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-enum-ext' # nunui: count, sum, each_slice and the like, which codes use
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-fiber' # nunui: for mruby-enumerator
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-enumerator' # nunui: each_slice(2).to_a, each_with_index.map and the like without a block
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-numeric-ext' # nunui: even?, odd?, pow, digits and the like, which codes use
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-compar-ext' # nunui: clamp, which codes use to keep a value in range
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-hash-ext' # nunui: dig, slice, except, transform_values, compact and the like
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-range-ext' # nunui: Range#size, first(n), cover? and the like
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-object-ext' # nunui: tap, then, itself
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-proc-ext' # nunui: proc { }, Proc#curry, >> and the like
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-symbol-ext' # nunui: Symbol#upcase, length, start_with? and the like
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-class-ext' # nunui: Module#name, Class#subclasses and the like, to show a class
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-exception-ext' # nunui: Exception#full_message and the like, to show an error
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-objectspace'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-metaprog'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-error'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-sprintf'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-math'
  conf.gem core: 'picoruby-esp32'
  conf.gem core: "picoruby-shell"
  conf.gem core: "picoruby-picoline"
  conf.gem core: "picoruby-vim" # nunui: to edit files on the device

  # stdlib
  conf.gem core: 'picoruby-rng'
  conf.gem core: 'picoruby-base64'
  conf.gem core: 'picoruby-yaml'
  conf.gem core: 'picoruby-json' # nunui: parse replies from the server
  conf.gem core: 'picoruby-regexp' # nunui: Regexp, scan and the like. Also replaces sub, gsub and more of String, see README.md
  conf.gem gemdir: '../mrbgems/picoruby-pdm-mic' # nunui: microphone
  conf.gem gemdir: '../mrbgems/picoruby-nunui-pad' # nunui: touch and voltage of the palm pads
  conf.gem gemdir: '../mrbgems/picoruby-nunui-equip' # nunui: the lightstick on LINE_R
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wake-word' # nunui: wake word in the microphone's samples

  # peripherals
  conf.gem core: 'picoruby-gpio'
  conf.gem core: 'picoruby-i2c'
  conf.gem gemdir: '../mrbgems/picoruby-nunui-mma8451q' # nunui: the accelerometer in the head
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
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-pack'
  conf.gem core: 'picoruby-net-ntp'
  conf.gem core: 'picoruby-net-websocket' # nunui: /v1/live, which hears the end of the speech
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wsmask' # nunui: masks the WebSocket frames in C
  conf.gem gemdir: '../mrbgems/picoruby-nunui-wifi-power' # nunui: keeps the Wi-Fi awake while talking
  conf.gem gemdir: '../../common/mrbgems/picoruby-nunui-espnow' # nunui: talks with devices nearby, and relays the voice to the relay board
  conf.gem gemdir: '../mrbgems/picoruby-nunui-ds-key' # nunui: the mTLS client key in the DS peripheral
  # conf.gem core: 'picoruby-adafruit_sk6812' # nunui: not used, and it takes Ruby heap at boot
end
