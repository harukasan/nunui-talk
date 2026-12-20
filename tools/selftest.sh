#!/bin/bash
# Runs the firmware's self-test over the USB serial console and prints its lines
# (see firmware/app/lib/nui/self_test.rb). The nui must be waiting for a tap.
#
#   tools/selftest.sh                       # PORT is found as rake flash does
#   PORT=/dev/ttyACM0 tools/selftest.sh
#
# Exits 0 when every check passed, 1 when one failed, and 2 when no result came
# in TIMEOUT seconds (default 60). Close `rake monitor` first: only one program
# can read the port.
set -eu

if [ -z "${PORT:-}" ]; then
  if [ "$(uname)" = Darwin ]; then
    PORT=$(ls /dev/cu.usbmodem* 2>/dev/null | head -n 1 || true)
  else
    PORT=/dev/ttyACM0
  fi
fi
if [ -z "$PORT" ] || [ ! -e "$PORT" ]; then
  echo "selftest.sh: no serial port (set PORT)" >&2
  exit 2
fi
TIMEOUT=${TIMEOUT:-60}

exec 3<>"$PORT"
stty 115200 raw -echo <&3

# The nui reads the console every 20ms while it waits for a tap. If it is
# talking, it gets to the line later; if "begin" does not come, ask again.
printf 'selftest\r' >&3
deadline=$((SECONDS + TIMEOUT))
asked_at=$SECONDS
begun=false
partial=""
while [ $SECONDS -lt $deadline ]; do
  # A read that times out keeps the half line it got, so the next one adds to it.
  if ! IFS= read -r -t 1 line <&3; then
    partial="$partial$line"
    if ! $begun && [ $((SECONDS - asked_at)) -ge 10 ]; then
      printf 'selftest\r' >&3
      asked_at=$SECONDS
    fi
    continue
  fi
  line="$partial${line%$'\r'}"
  partial=""
  case "$line" in
    "selftest: begin")
      begun=true
      echo "$line"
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
done
echo "selftest.sh: no result in ${TIMEOUT}s" >&2
exit 2
