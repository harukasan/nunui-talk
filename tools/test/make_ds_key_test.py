#!/usr/bin/env python3
"""Tests of tools/make-ds-key.py. Usage: python3 tools/test/make_ds_key_test.py

Needs the Python package "cryptography", as the script does.
"""
import hashlib
import importlib.util
import struct
import unittest
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric import rsa

SCRIPT = Path(__file__).resolve().parent.parent / "make-ds-key.py"
spec = importlib.util.spec_from_file_location("make_ds_key", SCRIPT)
make_ds_key = importlib.util.module_from_spec(spec)
spec.loader.exec_module(make_ds_key)


def number(seed, bits):
    """A fixed number of that many bits, odd and with its top bit set."""
    data = b"".join(hashlib.sha256(f"{seed}{i}".encode()).digest() for i in range(bits // 256))
    return int.from_bytes(data, "big") | (1 << (bits - 1)) | 1


class DSDataTest(unittest.TestCase):
    def test_fixed_numbers_give_the_known_data(self):
        # Not a real key: the numbers only have the sizes of one. The data was
        # the same as from Espressif's configure_ds.py (esp_secure_cert_mgr)
        # when this digest was taken, so a change here changes what the device gets.
        bits = 2048
        m = number("modulus", bits)
        y = number("exponent", bits) >> 1
        data = make_ds_key.ds_data(y, m, bits, bytes(range(32)), bytes(range(16)))
        self.assertEqual(1604, len(data))
        self.assertEqual(bits // 32 - 1, struct.unpack_from("<I", data)[0])
        self.assertEqual(bytes(range(16)), data[4:20])
        self.assertEqual(EXPECTED_SHA256, hashlib.sha256(data).hexdigest())

    def test_the_data_of_a_key_signs_as_the_key(self):
        for bits in (2048, 3072):
            key = rsa.generate_private_key(public_exponent=65537, key_size=bits)
            numbers = key.private_numbers()
            hmac_key = bytes(range(32))
            data = make_ds_key.ds_data(numbers.d, numbers.public_numbers.n, bits, hmac_key, bytes(16))
            make_ds_key.check_ds_data(data, hmac_key, key.public_key())

    def test_another_hmac_key_does_not_decrypt_the_data(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        numbers = key.private_numbers()
        data = make_ds_key.ds_data(numbers.d, numbers.public_numbers.n, 2048, bytes(range(32)), bytes(16))
        with self.assertRaises(RuntimeError):
            make_ds_key.check_ds_data(data, bytes(32), key.public_key())


EXPECTED_SHA256 = "0ef7480db50c6d24e85e210023bf3c3ad8f9f8ddbe489bcd9d178b084aece3bd"

if __name__ == "__main__":
    unittest.main()
