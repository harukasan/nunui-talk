# Reading from the nui's shell over USB serial, for record.py.
import time


class Shell:
    """Reads what the nui prints. `p` is the open serial port."""

    def read(s, n=65536):
        d = s.p.read(n)
        # the shell asks the terminal for its state and size, and waits
        if b'\x1b[5n' in d: s.p.write(b'\x1b[0n')
        if b'\x1b[6n' in d: s.p.write(b'\x1b[40;250R')
        return d

    def wait_for(s, pat, t):
        b = b''; end = time.time() + t
        while time.time() < end:
            b += s.read(4096)
            if pat in b: return b
        return b

    def idle(s, quiet=0.3, maxt=30):
        """Reads until nothing has come for `quiet` seconds."""
        b = b''; last = time.time(); end = time.time() + maxt
        while time.time() < end:
            d = s.read()
            if d: b += d; last = time.time()
            elif time.time() - last > quiet: break
        return b
