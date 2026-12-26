#!/usr/bin/env python3
"""Tests of tools/make-ds-key.py. Usage: python3 tools/test/make_ds_key_test.py

Needs the Python package "cryptography", as the script does.
"""
import contextlib
import hashlib
import importlib.util
import io
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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

class MainTest(unittest.TestCase):
    """What main() leaves behind, with espefuse replaced: nothing here touches a device."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)
        self.ds, self.csr = self.out / "client.ds", self.out / "client.csr"

    def run_main(self, *arguments, purposes=(), burn=True):
        """Runs main() and returns (what it exited with or None, the mock of burn, stdout)."""
        burn_mock = mock.Mock(side_effect=burn if isinstance(burn, BaseException) else None, return_value=burn)
        stdout = io.StringIO()
        argv = ["make-ds-key.py", "--out", str(self.out), "--bits", "2048", *arguments]
        with (
            mock.patch.object(sys, "argv", argv),
            mock.patch.object(make_ds_key, "espefuse", return_value="espefuse"),
            mock.patch.object(make_ds_key, "key_purpose", side_effect=list(purposes)),
            mock.patch.object(make_ds_key, "burn", burn_mock),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            try:
                make_ds_key.main()
                ended = None
            except SystemExit as e:
                ended = e.code
        return ended, burn_mock, stdout.getvalue()

    def assert_kept(self):
        self.assertEqual(self.ds.stat().st_size, 1604)
        self.assertIn("BEGIN CERTIFICATE REQUEST", self.csr.read_text())

    def assert_nothing_written(self):
        self.assertEqual(list(self.out.iterdir()), [])

    def test_a_burned_key_keeps_the_files(self):
        ended, burn, stdout = self.run_main("--port", "PORT", "--key-block", "2", purposes=["USER", make_ds_key.PURPOSE])
        self.assertIsNone(ended)
        self.assert_kept()
        self.assertIn("BEGIN CERTIFICATE REQUEST", stdout)
        self.assertEqual(burn.call_args.args[1:], ("espefuse", "PORT", 2))
        self.assertEqual(len(burn.call_args.args[0]), 32)

    def test_a_declined_burn_removes_the_files(self):
        # espefuse ends without an error when the user does not answer BURN.
        ended, _, stdout = self.run_main("--port", "PORT", purposes=["USER", "USER"])
        self.assertIn("was not burned", ended)
        self.assert_nothing_written()
        self.assertEqual(stdout, "")

    def test_an_error_after_the_key_was_burned_keeps_the_files(self):
        ended, _, _ = self.run_main("--port", "PORT", purposes=["USER", make_ds_key.PURPOSE], burn=False)
        self.assertIsNone(ended)
        self.assert_kept()

    def test_a_failed_burn_that_cannot_be_read_back_keeps_the_files(self):
        ended, _, _ = self.run_main("--port", "PORT", purposes=["USER", None], burn=False)
        self.assertIn("Could not tell", ended)
        self.assert_kept()

    def test_a_failed_burn_keeps_the_files_even_when_the_block_reads_unused(self):
        ended, _, _ = self.run_main("--port", "PORT", purposes=["USER", "USER"], burn=False)
        self.assertIn("Could not tell", ended)
        self.assert_kept()

    def test_an_interrupted_burn_keeps_the_files(self):
        with self.assertRaises(KeyboardInterrupt):
            self.run_main("--port", "PORT", purposes=["USER"], burn=KeyboardInterrupt())
        self.assert_kept()

    def test_a_block_in_use_writes_nothing_and_does_not_burn(self):
        ended, burn, _ = self.run_main("--port", "PORT", purposes=["HMAC_UP"])
        self.assertIn("in use", ended)
        self.assert_nothing_written()
        burn.assert_not_called()

    def test_unreadable_efuses_write_nothing_and_do_not_burn(self):
        ended, burn, _ = self.run_main("--port", "PORT", purposes=[None])
        self.assertIn("Could not read", ended)
        self.assert_nothing_written()
        burn.assert_not_called()

    def test_the_files_of_another_key_are_not_replaced(self):
        self.ds.write_bytes(b"another key")
        ended, burn, _ = self.run_main("--port", "PORT", purposes=["USER"])
        self.assertIn("already exists", ended)
        self.assertEqual(self.ds.read_bytes(), b"another key")
        self.assertFalse(self.csr.exists())
        burn.assert_not_called()

    def test_the_hmac_key_goes_to_a_file_instead_of_the_efuse(self):
        key_file = self.out / "hmac.bin"
        ended, burn, _ = self.run_main("--hmac-key-file", str(key_file))
        self.assertIsNone(ended)
        self.assert_kept()
        self.assertEqual(key_file.stat().st_size, 32)
        self.assertEqual(key_file.stat().st_mode & 0o777, 0o600)
        burn.assert_not_called()

    def test_the_hmac_key_file_may_not_be_one_of_the_outputs(self):
        ended, _, _ = self.run_main("--hmac-key-file", str(self.ds))
        self.assertIn("Give another file", ended)
        self.assert_nothing_written()


if __name__ == "__main__":
    unittest.main()
