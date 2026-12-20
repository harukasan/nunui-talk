#!/bin/bash
# Runs the firmware's self-test over the USB serial console and prints its lines
# (see firmware/app/lib/nui/self_test.rb). The nui must be waiting for a tap; if
# it is talking, it runs the test once it waits again.
#
#   tools/selftest.sh                       # PORT is found as rake flash does
#   PORT=/dev/ttyACM0 tools/selftest.sh
#
# Exits 0 when no check failed (each passed or was skipped), 1 when one failed
# or the run broke ("selftest: done error"), and 2 when the port cannot be used
# or no result came in TIMEOUT seconds (default 90, as a reset board takes a
# while to be ready). Close `rake monitor` first:
# only one program can read the port.
#
# Opening the port may reset the board (on macOS it does). Then the port goes
# away for a moment: it is opened again, and "selftest" is sent again once the
# nui says "nui: ready", as what was sent before the reset is lost. Otherwise
# "selftest" is sent only once, as the nui would run each again.
#
# Reads a byte at a time, as bash 3.2 (macOS) loses a half line when read -t
# times out.
set -u

fail() {
  echo "selftest.sh: $*" >&2
  exit 2
}

if [ -z "${PORT:-}" ]; then
  if [ "$(uname)" = Darwin ]; then
    PORT=$(ls /dev/cu.usbmodem* 2>/dev/null | head -n 1)
  else
    PORT=/dev/ttyACM0
  fi
fi
[ -n "$PORT" ] && [ -e "$PORT" ] || fail "no serial port (set PORT)"
TIMEOUT=${TIMEOUT:-90}

open_port() {
  { exec 3<>"$PORT"; } 2>/dev/null && stty 115200 raw -echo <&3 2>/dev/null
}

# Waits for the port to come back after a reset.
reopen_port() {
  exec 3<&- 2>/dev/null
  while [ $SECONDS -lt $deadline ]; do
    sleep 1
    [ -e "$PORT" ] && open_port && return 0
  done
  return 1
}

ask() {
  printf 'selftest\r' >&3 2>/dev/null
}

deadline=$((SECONDS + TIMEOUT))
open_port || fail "cannot open $PORT"
ask || fail "cannot write to $PORT"
begun=false
line=""
while [ $SECONDS -lt $deadline ]; do
  c=""
  IFS= read -r -n 1 -t 1 c <&3
  status=$?
  if [ $status -gt 128 ]; then
    continue # nothing in a second
  elif [ $status -ne 0 ]; then
    reopen_port || fail "lost $PORT"
    line=""
    continue
  fi
  # read -n 1 gives "" for the newline that ends a line.
  if [ -n "$c" ]; then
    line="$line$c"
    continue
  fi
  line=${line%$'\r'}
  # A log line without its newline (or bytes from before a reset) can come
  # just before a line of the test: keep only the test's line.
  case "$line" in
    ?*"selftest: "*) line="selftest: ${line#*selftest: }" ;;
  esac
  case "$line" in
    "nui: ready"*)
      # The board started again: ask again, unless the test already began.
      $begun || ask
      ;;
    "selftest: begin")
      begun=true
      echo "$line"
      ;;
    "selftest: done error "*)
      echo "$line"
      exit 1
      ;;
    "selftest: done "*)
      echo "$line"
      case "$line" in
        *" fail=0 "*) exit 0 ;;
        *) exit 1 ;;
      esac
      ;;
    selftest:*)
      echo "$line"
      ;;
  esac
  line=""
done
fail "no result in ${TIMEOUT}s"
