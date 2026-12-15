# sprcheck.py - every sprite the hardware has, checked: each chip's library is given all its
# sprites (Zxn 128, Tms9918 32, V9938 32, V9990 125, Cpc 16), each one moving, bouncing and
# animating on its own for 25 frames, and what the chip was sent is compared with the same
# movement worked out here. Runs on NTC's own machine models (test/zxnrun.py, msxrun.py,
# cpcrun.py), so it needs python3 with the z80 module, node and sjasmplus (on the PATH, or
# SJASMPLUS=path) - nothing else.
#
#   python3 tools/run/sprcheck.py [zxn] [tms9918] [v9938] [v9990] [cpc]      (none named: all)
#
# Prints one line a chip (ok / FAIL) and the T states one Frame took; ends 1 if any failed.
# (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
import sys, os, io, runpy, tempfile, shutil, contextlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..')                    # src/hwlib
TEST = os.path.abspath(os.path.join(ROOT, '..', '..', 'test'))   # NTC's test folder
sys.path.insert(0, TEST)
if os.environ.get('SJASMPLUS'): os.environ['PATH'] = os.path.dirname(os.environ['SJASMPLUS']) + os.pathsep + os.environ['PATH']

FRAMES = 25
CHIPS = {   # the class, its sprites, the Bounds, a line of its own for each sprite
    'zxn':     ('Zxn', 128, (32, 32, 271, 207), ''),
    'tms9918': ('Tms9918', 32, (0, 0, 239, 175), 'Tms9918.Colour i, 1 + (i Mod 14)'),
    'v9938':   ('V9938', 32, (0, 0, 239, 175), 'V9938.Colour i, 1 + (i Mod 14)'),
    'v9990':   ('V9990', 125, (0, 0, 239, 175), 'V9990.Shades i, i And 3'),
    'cpc':     ('Cpc', 16, (0, 16, 150, 184), ''),
}

def program(cls, n, b, own, frames):
    cpc = cls == 'Cpc'
    return '\n'.join([
        'Option Explicit', 'Dim i As Integer, n As Integer',
        'Mode 0' if cpc else '',
        '%s.Init' % cls,
        '%s.Frame' % cls if cpc else '',                 # (a Frame with no sprite yet)
        'For i = 0 To 3 : Cpc.Pattern i, Art.Ball() + i * 320 : Next' if cpc else '',
        '%s.Bounds %d, %d, %d, %d' % ((cls,) + b),
        'For i = 0 To %d' % (n - 1),
        '  %s.Put i, %d + i, %d + (i * 7) Mod 100, i And 3' % (cls, b[0] + 2, b[1] + 4),
        '  %s.Move i, (i Mod 5) - 2, 1 + (i Mod 3)' % cls,
        '  If i And 1 Then %s.Anim i, i And 3, 4, 1 + (i Mod 4)' % cls,
        '  ' + own,
        'Next',
        'For n = 1 To %d' % frames,
        '  %s.Frame' % cls,
        '  If n = 10 Then %s.Hide 5' % cls,
        'Next',
        ('Graphics.DoubleBuffer 0 : Mode 1 : For i = 0 To %d : Print %s.X(i); " "; %s.Y(i) : Next' % (n - 1, cls, cls)) if cpc else '',
        ''])

def expect(n, b, steps):
    # the sprites after so many of Frame's steps: [x, y, pattern, shown]
    out = []
    for i in range(n):
        x = b[0] + 2 + i; y = b[1] + 4 + (i * 7) % 100; p = i & 3
        vx = (i % 5) - 2; vy = 1 + (i % 3)
        af = i & 3; ac = 4 if i & 1 else 0; ad = 1 + (i % 4); at = ad
        on = True
        for f in range(1, steps + 1):
            if not on: break
            x += vx
            if x < b[0]: x = b[0]; vx = -vx
            if x > b[2]: x = b[2]; vx = -vx
            y += vy
            if y < b[1]: y = b[1]; vy = -vy
            if y > b[3]: y = b[3]; vy = -vy
            if ac:
                at -= 1
                if at <= 0:
                    at = ad; p += 1
                    if p >= af + ac: p = af
            if i == 5 and f == 10: on = False          # Hide 5 after the tenth Frame
        out.append([x, y, p, on])
    return out

def run_zxn(tmp, bas, files):
    import zxnrun
    keep = {}; orig = zxnrun.run
    def run(asm, syms, typed):
        keep['z'] = orig(asm, syms, typed); return keep['z']
    zxnrun.run = run
    sys.argv = ['ntcrun.py', bas, ''] + files + ['--platform=zxn']
    try: runpy.run_path(os.path.join(TEST, 'ntcrun.py'), run_name='__main__')
    except SystemExit: pass
    zxnrun.run = orig
    return keep.get('z')

def run_cpc(tmp, bas, files):
    import cpcrun
    keep = {}; oi = cpcrun.CPC.__init__
    def init(s, *a, **k):
        oi(s, *a, **k); keep['c'] = s
    cpcrun.CPC.__init__ = init
    sys.argv = ['ntcrun.py', bas, ''] + files + ['--platform=cpc']
    try: runpy.run_path(os.path.join(TEST, 'ntcrun.py'), run_name='__main__')
    except SystemExit: pass
    cpcrun.CPC.__init__ = oi
    return keep.get('c')

def run_msx(tmp, bas, files, v9990):
    # the msxdos platform's model: the chip's frame bit is given here (the model has none)
    if v9990: os.environ['NTC_V9990'] = '1'
    else: os.environ.pop('NTC_V9990', None)
    import msxrun
    keep = {}; oi = msxrun.MsxDos.inp2; oo = msxrun.MsxDos.out2
    def inp2(s, port):
        keep['h'] = s; lo = port & 0xFF
        if lo == 0x99: s.vlatch = None; return 0x80                 # the TMS9918 / V9938 status: a frame
        if lo == 0x65 and s.v99 is not None:                        # the V9990's: in the blank, out, in ...
            s.vr = 0x40 - getattr(s, 'vr', 0); return s.vr
        return oi(s, port)
    def out2(s, port, val):
        keep['h'] = s; return oo(s, port, val)
    msxrun.MsxDos.inp2 = inp2; msxrun.MsxDos.out2 = out2
    sys.argv = ['msxrun.py', bas, ''] + files
    try: msxrun.main()
    except SystemExit: pass
    msxrun.MsxDos.inp2 = oi; msxrun.MsxDos.out2 = oo
    return keep.get('h')

def one(chip, frames):
    cls, n, b, own = CHIPS[chip]
    tmp = tempfile.mkdtemp(prefix='sprcheck_')
    try:
        bas = os.path.join(tmp, 'spr.bas')
        open(bas, 'w').write(program(cls, n, b, own, frames))
        files = []
        for src, dst in ((os.path.join(ROOT, 'lib', cls + '.cls'), cls + '.cls'),
                         (os.path.join(ROOT, 'tests', 'cpc' if chip == 'cpc' else 'cube_msx1' if chip != 'zxn' else 'cube_next', 'Art.cls'), 'Art.cls')):
            shutil.copyfile(src, os.path.join(tmp, dst)); files.append(os.path.join(tmp, dst))
        buf = io.StringIO()
        os.environ.setdefault('NTC_LIMIT', '40000')
        with contextlib.redirect_stdout(buf):
            if chip == 'zxn': m = run_zxn(tmp, bas, files)
            elif chip == 'cpc': m = run_cpc(tmp, bas, files)
            else: m = run_msx(tmp, bas, files, chip == 'v9990')
        return m, buf.getvalue()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

def check(chip):
    cls, n, b, own = CHIPS[chip]
    m, text = one(chip, FRAMES)
    if m is None or 'ERR ' in text: return 'no run: ' + text.strip()[-200:], 0
    bad = []
    if chip == 'zxn':
        e = expect(n, b, FRAMES - 1)                    # the hardware has what the last Frame sent: before its step
        for i, (x, y, p, on) in enumerate(e):
            want = [x & 255, y & 255, (x >> 8) & 1, 0x80 | p] if on else [0, 0, 0, 0]
            if list(m.sattr[i][:4]) != want: bad.append('sprite %d: %s, not %s' % (i, list(m.sattr[i][:4]), want))
        T = m.T
    elif chip in ('tms9918', 'v9938'):
        # the list sent is the one made the Frame before: after FRAMES - 1 steps, turned round FRAMES - 2
        e = expect(n, b, FRAMES - 1); rot = (FRAMES - 2) % n
        at, end = (0x1B00, 0xD0) if chip == 'tms9918' else (0x1E00, 0xD8)
        k = 0
        for j in range(n):
            i = (j + rot) % n; x, y, p, on = e[i]
            if not on: continue
            got = list(m.vram[at + k * 4:at + k * 4 + 4]); c = 1 + (i % 14)
            want = [(y - 1) & 255, x & 255, (p * 4) & 255, c]
            if chip == 'v9938':
                got = got[:3]; want = want[:3]
                if list(m.vram[0x1C00 + k * 16:0x1C00 + k * 16 + 16]) != [c] * 16: bad.append('sprite %d: its colours' % i)
            if got != want: bad.append('sprite %d (place %d): %s, not %s' % (i, k, got, want))
            k += 1
        if m.vram[at + k * 4] != end: bad.append('the list does not end after %d sprites' % k)
        T = m.T
    elif chip == 'v9990':
        e = expect(n, b, FRAMES - 1); v = m.v99.vram
        for i, (x, y, p, on) in enumerate(e):
            got = list(v[0x3FE00 + i * 4:0x3FE00 + i * 4 + 4])
            if on:
                want = [(y - 1) & 255, p, x & 255, ((i & 3) << 6) | ((x >> 8) & 3)]
                if got != want: bad.append('sprite %d: %s, not %s' % (i, got, want))
            elif not got[3] & 0x10: bad.append('sprite %d: not hidden' % i)
        T = m.T
    else:
        e = expect(n, b, FRAMES)                         # Cpc's Frame steps, then draws
        nums = [int(t) for t in text.replace('-', ' -').split() if t.lstrip('-').isdigit()]
        want = [v for x, y, p, on in e for v in (x, y)]
        if nums[:len(want)] != want: bad.append('positions: %s ..., not %s ...' % (nums[:8], want[:8]))
        T = getattr(m, 'T', 0)
    return ('; '.join(bad[:3]) + (' (%d wrong)' % len(bad) if len(bad) > 3 else '')) if bad else '', T

def frame_t(chip):
    # the T states of one Frame with every sprite moving: two runs, 4 and 24 frames
    a = one(chip, 4)[0]; c = one(chip, 24)[0]
    try: return (c.T - a.T) // 20
    except Exception: return 0

def main():
    names = [a.lower() for a in sys.argv[1:]] or list(CHIPS)
    fail = 0
    for chip in names:
        if chip not in CHIPS: print('unknown: ' + chip); fail = 1; continue
        cls, n = CHIPS[chip][0], CHIPS[chip][1]
        err, T = check(chip)
        t = frame_t(chip) if not err and chip != 'cpc' else 0
        if err: print('FAIL %s: %s' % (cls, err)); fail = 1
        else: print('ok   %s: %d sprites, each as worked out%s' % (cls, n, (', a Frame %d T%s' % (t, ' with its wait for the frame (28 MHz: 559104 a frame)' if chip == 'zxn' else '')) if t else ''))
    sys.exit(fail)

if __name__ == '__main__':
    main()
