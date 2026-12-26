# Copied from R2P2-ESP32/components/picoruby-esp32/build_config/xtensa-esp-picoruby.rb.
# Compared to it: no network, since our own C handles Wi-Fi, and only the gems
# that the console and app/ use, since the AtomS3U has no PSRAM.
# The name is also PICORUBY_BUILD_NAME in the Rakefile.
MRuby::CrossBuild.new('esp32-nunui-gateway') do |conf|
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
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-enum-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-fiber'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-enumerator'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-numeric-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-compar-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-hash-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-range-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-object-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-proc-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-symbol-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-class-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-exception-ext'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-objectspace'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-metaprog'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-error'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-sprintf'
  conf.gem gemdir: '../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-math'
  conf.gem core: 'picoruby-esp32'
  conf.gem core: "picoruby-shell"
  conf.gem core: "picoruby-picoline"
  conf.gem core: "picoruby-vim"

  # stdlib
  conf.gem core: 'picoruby-rng'
  conf.gem core: 'picoruby-base64'
  conf.gem core: 'picoruby-yaml'
  conf.gem core: 'picoruby-json'

  conf.gem core: 'picoruby-gpio'
  conf.gem core: 'picoruby-rmt' # the LED
  conf.gem gemdir: '../mrbgems/picoruby-nunui-gateway'
  conf.gem gemdir: '../../common/mrbgems/picoruby-nunui-espnow'
end
