#!/usr/bin/env python3
"""Makes the device's client key for the ESP32-S3's Digital Signature (DS) peripheral.

The RSA private key is made here, encrypted for the DS peripheral of one
device, and then forgotten: it is never written to a file. Only that device can
sign with it, and nothing can read it back, not even the device's firmware.

  1. Makes an RSA key and a CSR for a Cloudflare client certificate.
  2. Encrypts the RSA key with a key derived from a random HMAC key, and
     writes it as firmware/storage/etc/client.ds for the device's /etc.
  3. Burns the HMAC key into an eFuse key block of the device with espefuse
     (purpose HMAC_DOWN_DIGITAL_SIGNATURE, read-protected). This cannot be
     undone, and espefuse asks before it burns. The script then reads the
     block's purpose back: the files of step 2 are removed only when espefuse
     was told not to burn, and are kept whenever the key may be in the eFuse.

Paste the CSR into Cloudflare's "Create Client Certificate" ("Use my private
key and CSR"), and save the issued certificate as firmware/storage/etc/client.crt.
Keep client.csr: the same CSR gets a new certificate when this one expires.

Usage: tools/make-ds-key.py --port /dev/ttyACM0 [--name nunui-1] [--bits 3072] [--key-block 0]

Needs the Python package "cryptography" and espefuse, both in ESP-IDF's
Python environment (source export.sh first).
"""
import argparse
import hashlib
import hmac
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.x509.oid import NameOID

ETC = Path(__file__).resolve().parent.parent / "firmware" / "storage" / "etc"
# The DS peripheral of the ESP32-S3 takes operands of up to 4096 bits, and the
# encrypted parameters always have that size (ESP_DS_C_LEN in esp_ds.h).
MAX_BITS = 4096
KEY_BITS = [2048, 3072, 4096]
KEY_BLOCKS = range(6)
PURPOSE = "HMAC_DOWN_DIGITAL_SIGNATURE"


def little_endian(number, bits=MAX_BITS):
    return number.to_bytes(bits // 8, "little")


def ds_aes_key(hmac_key):
    """The key the DS peripheral derives from the eFuse key to decrypt the parameters."""
    return hmac.new(hmac_key, b"\xff" * 32, hashlib.sha256).digest()


def ds_data(y, m, bits, hmac_key, iv):
    """The device's esp_ds_data_t: the RSA length, the IV and the encrypted parameters.

    y is the private exponent and m the modulus of the RSA key of that many
    bits. Follows "Digital Signature (DS)" in the ESP-IDF Programming Guide for
    the ESP32-S3: P = Y || M || Rb || MD || M' || L || padding, AES-256-CBC with
    the key derived from the HMAC key.
    """
    rb = (1 << (bits * 2)) % m
    m_prime = (-pow(m, -1, 1 << 32)) & 0xFFFFFFFF
    length = bits // 32 - 1
    operands = little_endian(y) + little_endian(m) + little_endian(rb)
    tail = struct.pack("<II", m_prime, length)
    md = hashlib.sha256(operands + tail + iv).digest()
    plain = operands + md + tail + b"\x08" * 8
    encryptor = Cipher(algorithms.AES(ds_aes_key(hmac_key)), modes.CBC(iv)).encryptor()
    c = encryptor.update(plain) + encryptor.finalize()
    return struct.pack("<I", length) + iv + c


def check_ds_data(data, hmac_key, public_key):
    """Decrypts the data as the DS peripheral does, signs with it and verifies the signature."""
    length = struct.unpack_from("<I", data)[0]
    iv, c = data[4:20], data[20:]
    decryptor = Cipher(algorithms.AES(ds_aes_key(hmac_key)), modes.CBC(iv)).decryptor()
    plain = decryptor.update(c) + decryptor.finalize()
    size = MAX_BITS // 8
    operands, md, tail = plain[: size * 3], plain[size * 3 : size * 3 + 32], plain[size * 3 + 32 : size * 3 + 40]
    if hashlib.sha256(operands + tail + iv).digest() != md:
        raise RuntimeError("the digest of the DS parameters does not match")
    if struct.unpack("<II", tail)[1] != length or plain[-8:] != b"\x08" * 8:
        raise RuntimeError("the length or the padding of the DS parameters is wrong")
    y = int.from_bytes(operands[:size], "little")
    m = int.from_bytes(operands[size : size * 2], "little")
    key_bytes = (length + 1) * 4
    # PKCS#1 v1.5 for SHA-256, as esp_ds_rsa_sign pads before the peripheral signs.
    message = b"nunui"
    digest_info = bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(message).digest()
    padded = b"\x00\x01" + b"\xff" * (key_bytes - len(digest_info) - 3) + b"\x00" + digest_info
    signature = pow(int.from_bytes(padded, "big"), y, m).to_bytes(key_bytes, "big")
    public_key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())


def csr_pem(private_key, name):
    request = (
        x509.CertificateSigningRequestBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]))
        .sign(private_key, hashes.SHA256())
    )
    return request.public_bytes(serialization.Encoding.PEM)


def espefuse():
    for command in ("espefuse.py", "espefuse"):
        if shutil.which(command):
            return command
    sys.exit("espefuse is not found. Load ESP-IDF first (source export.sh).")


def run_espefuse(command, port, *arguments):
    """Runs espefuse on the device, and returns whether it ended without an error."""
    # Its output goes to stderr, so that stdout has only the CSR.
    return subprocess.run([command, "--chip", "esp32s3", "--port", port, *arguments], stdout=sys.stderr).returncode == 0


def key_purpose(command, port, key_block):
    """Reads the purpose of the eFuse key block ("USER" when unused), or None when it cannot be read."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "summary.json"
        if not run_espefuse(command, port, "summary", "--format", "json", "--file", str(path)):
            return None
        try:
            return json.loads(path.read_text())[f"KEY_PURPOSE_{key_block}"]["value"]
        except (OSError, ValueError, KeyError, TypeError):
            return None


def burn(hmac_key, command, port, key_block):
    """Burns the HMAC key with espefuse, which asks before it burns. Returns whether espefuse ended without an error."""
    # The key is in a file only while espefuse runs.
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "hmac_key.bin"
        write_new(path, hmac_key, 0o600)
        try:
            return run_espefuse(command, port, "burn_key", f"BLOCK_KEY{key_block}", str(path), PURPOSE)
        finally:
            path.write_bytes(bytes(len(hmac_key)))


def write_new(path, data, mode=0o644):
    """Writes a new file, and fails when it exists: a file of another key is never replaced."""
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb") as file:
        file.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--name", default="nunui-1", help="the certificate's common name (default: nunui-1)")
    parser.add_argument("--bits", type=int, default=3072, choices=KEY_BITS, help="RSA key size (default: 3072)")
    parser.add_argument("--key-block", type=int, default=0, choices=KEY_BLOCKS, help="eFuse key block, BLOCK_KEY0 to 5 (default: 0)")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--port", help="the device's serial port, to burn the HMAC key into its eFuse")
    target.add_argument(
        "--hmac-key-file",
        type=Path,
        help="do not burn: write the HMAC key to this file instead, to burn it yourself "
        f"(espefuse.py burn_key BLOCK_KEYn FILE {PURPOSE}) and delete it after that",
    )
    parser.add_argument("--out", type=Path, default=ETC, help=f"where to write client.ds and client.csr (default: {ETC})")
    args = parser.parse_args()

    ds_path, csr_path = args.out / "client.ds", args.out / "client.csr"
    for path in (ds_path, csr_path, args.hmac_key_file):
        if path and path.exists():
            sys.exit(f"{path} already exists. Remove it first to make a new key.")
    if args.hmac_key_file and args.hmac_key_file.resolve() in (ds_path.resolve(), csr_path.resolve()):
        sys.exit(f"{args.hmac_key_file} is where client.ds or client.csr goes. Give another file for the HMAC key.")

    command = espefuse() if args.port else None
    if args.port:
        # Before anything is made: the device answers, and the block is free.
        purpose = key_purpose(command, args.port, args.key_block)
        if purpose is None:
            sys.exit(f"Could not read the eFuses of the device on {args.port}.")
        if purpose != "USER":
            sys.exit(f"BLOCK_KEY{args.key_block} is in use (KEY_PURPOSE_{args.key_block} is {purpose}). Give a free block with --key-block.")

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=args.bits)
    numbers = private_key.private_numbers()
    hmac_key = os.urandom(32)
    data = ds_data(numbers.d, numbers.public_numbers.n, args.bits, hmac_key, os.urandom(16))
    check_ds_data(data, hmac_key, private_key.public_key())
    csr = csr_pem(private_key, args.name)

    # The files come first. Once the HMAC key is burned, the eFuse block is of
    # use only with them, and the private key is gone when this script ends.
    write_new(ds_path, data)
    try:
        write_new(csr_path, csr)
    except BaseException:
        ds_path.unlink()
        raise
    if args.port:
        print(f"Burning the HMAC key into BLOCK_KEY{args.key_block} of the device on {args.port}.", file=sys.stderr)
        print("This cannot be undone. espefuse asks before it burns.", file=sys.stderr)
        # The files are needed whenever the key may be in the eFuse, and
        # espefuse's exit status does not tell: it is 0 when the user answers
        # no, and not 0 when it fails after it burned. So the block is read back.
        kept = (
            f"Kept {ds_path} and {csr_path}: they are needed if BLOCK_KEY{args.key_block} was burned "
            f"(KEY_PURPOSE_{args.key_block} in `espefuse.py summary` is then {PURPOSE}). Remove them if it was not."
        )
        try:
            ended_well = burn(hmac_key, command, args.port, args.key_block)
            purpose = key_purpose(command, args.port, args.key_block)
        except BaseException:
            print(f"\nStopped while burning. {kept}", file=sys.stderr)
            raise
        if purpose != PURPOSE:
            if ended_well and purpose == "USER":
                ds_path.unlink()
                csr_path.unlink()
                sys.exit(f"The HMAC key was not burned, so {ds_path} and {csr_path} were removed.")
            sys.exit(f"Could not tell whether the HMAC key was burned. {kept}")
    else:
        try:
            write_new(args.hmac_key_file, hmac_key, 0o600)
        except BaseException:
            ds_path.unlink()
            csr_path.unlink()
            raise
        print(f"Wrote the HMAC key to {args.hmac_key_file}. Burn it, and delete the file:", file=sys.stderr)
        print(f"  espefuse.py --chip esp32s3 --port PORT burn_key BLOCK_KEY{args.key_block} {args.hmac_key_file} {PURPOSE}", file=sys.stderr)

    print(f"Wrote {ds_path} (RSA {args.bits}, for BLOCK_KEY{args.key_block}) and {csr_path}:", file=sys.stderr)
    print(csr.decode(), end="")

if __name__ == "__main__":
    main()
