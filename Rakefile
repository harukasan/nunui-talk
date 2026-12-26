# Tasks for what the parts of this repository share: the R2P2-ESP32 submodule in
# vendor/, with our patches on it, and the code in common/. firmware/Rakefile
# builds the nui's firmware, and gateway/Rakefile the gateway.
require "shellwords"

REPO_ROOT = __dir__
VENDOR = File.join(REPO_ROOT, "vendor")
R2P2 = File.join(VENDOR, "R2P2-ESP32")
PICORUBY = File.join(R2P2, "components/picoruby-esp32/picoruby")
MACOS = RUBY_PLATFORM.include?("darwin")

# vendor/patches/*.patch apply to R2P2-ESP32, and vendor/patches/picoruby/*.patch
# to the PicoRuby submodule inside it. They change the submodules' files in
# place, so a copy of each applied patch is kept in the submodule's git
# directory, where `rake update` finds it to take the patch off again, even
# after the patch in this repository has been changed or removed.
R2P2_PATCHES = File.join(VENDOR, "patches/*.patch")
PICORUBY_PATCHES = File.join(VENDOR, "patches/picoruby/*.patch")

def applied_patches_dir(dir)
  File.join(`git -C #{dir.shellescape} rev-parse --absolute-git-dir`.chomp, "nunui-patches")
end

def apply_patches(dir, patches)
  record = applied_patches_dir(dir)
  mkdir_p record, verbose: false
  patches.sort.each do |patch|
    if system("git", "-C", dir, "apply", "--reverse", "--check", patch, err: File::NULL)
      puts "Already applied: #{File.basename(patch)}"
    else
      sh "git", "-C", dir, "apply", patch
    end
    cp patch, record, verbose: false
  end
end

# Takes off the patches that setup applied, newest first. A checkout set up
# before the copies were kept has no record, so the patches in this repository
# are tried instead. Stops without touching anything else when a patch does not
# come off cleanly, which means the files were changed by hand too. Without a
# record, a patch that this repository no longer has cannot be taken off, so it
# also stops when files are still changed afterwards, before the submodule
# update fails on them.
def unapply_patches(dir, patches)
  return unless File.exist?(File.join(dir, ".git"))
  record = applied_patches_dir(dir)
  recorded = Dir.exist?(record)
  patches = Dir[File.join(record, "*.patch")] if recorded
  patches.sort.reverse_each do |patch|
    if system("git", "-C", dir, "apply", "--reverse", "--check", patch, err: File::NULL)
      sh "git", "-C", dir, "apply", "--reverse", patch
    elsif system("git", "-C", dir, "apply", "--check", patch, err: File::NULL)
      puts "Not applied: #{File.basename(patch)}"
    else
      abort "#{File.basename(patch)} does not come off #{dir} cleanly.\n" \
            "Check your own changes with `git -C #{dir} diff` and take the patch off by hand."
    end
    rm_f File.join(record, File.basename(patch)), verbose: false
  end
  return if recorded || system("git", "-C", dir, "diff", "--quiet", "--ignore-submodules")
  abort "#{dir} has changed files, but no record of the patches that setup applied.\n" \
        "Patches applied by an older checkout may be left. Check them with `git -C #{dir} diff`,\n" \
        "take them off by hand (`git -C #{dir} checkout -- .` if none of the changes are yours),\n" \
        "and run `rake update` again."
end

desc "Initialize submodules, apply patches, and build host PicoRuby"
task :setup do
  sh "git", "-C", REPO_ROOT, "submodule", "update", "--init", "--recursive"
  apply_patches(R2P2, Dir[R2P2_PATCHES])
  apply_patches(PICORUBY, Dir[PICORUBY_PATCHES])
  # The host PicoRuby links libssl. Homebrew's OpenSSL is keg-only, so the linker
  # does not find it unless we point at it.
  env = {}
  openssl = MACOS ? `brew --prefix openssl@3 2>/dev/null`.chomp : ""
  unless openssl.empty?
    env["LIBRARY_PATH"] = [File.join(openssl, "lib"), ENV["LIBRARY_PATH"]].compact.join(":")
    env["CPATH"] = [File.join(openssl, "include"), ENV["CPATH"]].compact.join(":")
  end
  # R2P2's plain "setup" runs in Docker since 0.4; "native:setup" runs it here.
  Dir.chdir(R2P2) { sh env, "rake", "native:setup" }
end

desc "Move the submodules to the commits of this checkout: take the patches off, update, and set up again"
task :update do
  # The inner submodule first, since the outer one's checkout moves it.
  unapply_patches(PICORUBY, Dir[PICORUBY_PATCHES])
  unapply_patches(R2P2, Dir[R2P2_PATCHES])
  sh "git", "-C", REPO_ROOT, "submodule", "update", "--init", "--recursive"
  # Directories of submodules that upstream removed stay behind as untracked
  # files; list them, but leave deleting them to the user.
  leftovers = `git -C #{REPO_ROOT.shellescape} submodule foreach --recursive --quiet 'git status --porcelain | sed -n "s|^?? |$displaypath/|p"'`
  unless leftovers.empty?
    puts "Untracked files in the submodules (left over from removed submodules, or your own):", leftovers
  end
  # What was built from the old commits: PicoRuby for the ESP32, the firmware
  # that links it, and the gateway's program.
  rm_rf Dir[File.join(PICORUBY, "build/esp32-*")]
  rm_rf File.join(REPO_ROOT, "firmware/build")
  rm_rf File.join(REPO_ROOT, "gateway/build")
  Rake::Task[:setup].invoke
end

namespace :test do
  desc "Run the tests of the C parts of common/, on the host"
  task :c do
    require "tmpdir"
    common = File.join(REPO_ROOT, "common")
    espnow = File.join(common, "components/nunui-espnow")
    # espnow.c with a stand-in for the radio, in test/stub/espnow.
    include_dirs = [File.join(common, "mrbgems/picoruby-nunui-espnow/include"), espnow, File.join(common, "test/stub/espnow")]
    Dir.mktmpdir do |dir|
      { "espnow_test" => ["espnow.c", "espnow_core.c", "gateway_core.c"],
        "gateway_core_test" => ["gateway_core.c"],
        "send_lock_test" => ["send_lock.c"] }.each do |test, sources|
        exe = File.join(dir, test)
        sh "cc", "-O2", "-std=c11", "-Wall", "-Wextra", "-Werror", *include_dirs.map { |d| "-I#{d}" },
           *sources.map { |file| File.join(espnow, file) }, File.join(common, "test", "#{test}.c"),
           "-lm", "-o", exe
        sh exe
      end
    end
  end
end
