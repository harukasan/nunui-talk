# Makes the sounds for the hardware check of ToneListener (48kHz, 16 bits, mono).
# high.wav:  a steady 1kHz and 18.5-19.5kHz tones in turn, 500ms on, 250ms off, for bringup/mic48k.mrb
# notes.wav: C3 to C6 without the black keys, then all 37 keys, fading with harmonics, for the notes of tone_cue.mrb
# dial.wav:  1 to 9, *, 0, #, at 100ms on/off, then at 60ms on/off, for the touch tones of tone_cue.mrb
import array, math, wave
R = 48000

def tone(freqs, ms, amp, decay=0.0):
    n = R * ms // 1000
    out = []
    for i in range(n):
        t = i / R
        edge = min(1.0, i / (0.005 * R), (n - 1 - i) / (0.005 * R))
        out.append(amp * edge * math.exp(-decay * t) * sum(a * math.sin(2 * math.pi * f * t) for f, a in freqs))
    return out

def silence(ms):
    return [0.0] * (R * ms // 1000)

def save(name, samples):
    assert max(map(abs, samples)) < 1.0, name
    with wave.open(name, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(R)
        w.writeframes(array.array('h', [round(x * 32767) for x in samples]).tobytes())
    print(name, len(samples) / R, 's')

high = []
while len(high) < 45 * R:
    for f in (18500, 18750, 19000, 19250, 19500):
        high += tone([(f, 1.0)], 500, 0.6) + silence(250)
high = [x + 0.1 * math.sin(2 * math.pi * 1000 * i / R) for i, x in enumerate(high)]
save('high.wav', high)

def note(n, ms):
    f = 440 * 2 ** ((n - 69) / 12)
    return tone([(f, 1.0), (2 * f, 0.4), (3 * f, 0.2)], ms, 0.5, 3.0)

white = [n for n in range(48, 85) if n % 12 in (0, 2, 4, 5, 7, 9, 11)]
notes = []
for n in white: notes += note(n, 500) + silence(150)
notes += silence(1000)
for n in range(48, 85): notes += note(n, 300) + silence(150)
save('notes.wav', notes)

ROW, COL = (697, 770, 852, 941), (1209, 1336, 1477)
dial = []
for ms in (100, 60):
    for r, c in [(k // 3, k % 3) for k in range(12)]:
        dial += tone([(ROW[r], 1.0), (COL[c], 1.0)], ms, 0.4) + silence(ms)
    dial += silence(1000)
save('dial.wav', dial)
