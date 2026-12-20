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
# or no result came in TIMEOUT seconds (default 60). Close `rake monitor` first:
# only one program can read the port.
#
# Reads a byte at a time, as bash 3.2 (macOS) loses a half line when read -t
# times out, and sends "selftest" only once, as the nui would run each again.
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
TIMEOUT=${TIMEOUT:-60}

exec 3<>"$PORT" || fail "cannot open $PORT"
stty 115200 raw -echo <&3 || fail "cannot set up $PORT"
printf 'selftest\r' >&3 || fail "cannot write to $PORT"

deadline=$((SECONDS + TIMEOUT))
line=""
while [ $SECONDS -lt $deadline ]; do
  c=""
  IFS= read -r -n 1 -t 1 c <&3
  status=$?
  if [ $status -gt 128 ]; then
    continue # nothing in a second
  elif [ $status -ne 0 ]; then
    fail "lost $PORT"
  fi
  # read -n 1 gives "" for the newline that ends a line.
  if [ -n "$c" ]; then
    line="$line$c"
    continue
  fi
  line=${line%$'\r'}
  case "$line" in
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
