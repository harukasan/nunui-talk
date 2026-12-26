#!/usr/bin/env bash
# Creates the device's private key and a CSR for a Cloudflare client certificate.
# The key stays on this PC and the device. Paste the CSR into Cloudflare's
# "Create Client Certificate" ("Use my private key and CSR"), and save the
# issued certificate as firmware/storage/etc/client.crt.
# Usage: tools/make-client-csr.sh [device-name]
set -euo pipefail
name=${1:-nunui-1}
dir=$(cd "$(dirname "$0")/../firmware/storage/etc" && pwd)
# client.csr and client.ds may be of a key in the DS peripheral
# (tools/make-ds-key.py), whose CSR cannot be made again.
for file in client.key client.csr client.ds; do
  if [[ -e $dir/$file ]]; then
    echo "$dir/$file already exists. Remove it first to make a new key." >&2
    exit 1
  fi
done
# P-256 is light enough for mbedTLS on the ESP32-S3.
openssl ecparam -name prime256v1 -genkey -noout -out "$dir/client.key"
chmod 600 "$dir/client.key"
openssl req -new -key "$dir/client.key" -subj "/CN=$name" -out "$dir/client.csr"
echo "Wrote $dir/client.key (keep it secret) and $dir/client.csr:" >&2
cat "$dir/client.csr"
