# tools/runcyb.py - runs CyborgOS's N86.CYB (build/cyb) on a model of a CyborgOS slot: a Z80 (pip
# z80) with 64K, the program from &0100, a BDOS at &EF06 that does what N86 asks of CyborgOS's
# (the console: 1 2 6 9 10 11; the files: 14 15 16 17 18 19 20 21 22 23 25 26 33 35, in a folder), the
# command tail at &0080 and its first word in the FCB at &005C as CyborgOS leaves them. At the
# end (JP 0) the 8086 state is read back as tools/run86.py does: the registers, the flags (AF'),
# its memory (64K: what the slot holds of it, the rest 0).
# Checked as it runs: every BDOS call comes with the slot's interrupts on and the Z80's SP on
# io's stack (never in the image); --irq: an interrupt (a push of 6 bytes at SP) is made each
# time interrupts are on at a checked place, to show nothing of the image is under it.
# (c) 2026 Cyborg Unicorn Pty Ltd
#   python3 tools/runcyb.py "PROG.COM args" [--dir=folder] [--type=text] [--json=out.json] [--max=T] [--top=EF]
import sys, json, os, z80

args = [a for a in sys.argv[1:] if not a.startswith('--')]
opt = dict((a[2:].split('=', 1) + [''])[:2] for a in sys.argv[1:] if a.startswith('--'))
HERE = os.path.dirname(os.path.abspath(__file__))
B = opt.get('build', os.path.join(HERE, '..', 'build', 'cyb'))
S = json.load(open(os.path.join(B, 'n86.json')))['syms']
body = open(os.path.join(B, 'N86.CYB'), 'rb').read()[128:]
DIR = opt.get('dir', '.'); MAXT = int(float(opt.get('max', '4e9')))
TOP = int(opt.get('top', 'EF'), 16)
typed = list(opt.get('type', '').encode('latin1').decode('unicode_escape').encode('latin1'))
line = args[0] if args else ''

m = z80.Z80Machine(); mem = m.memory
m.set_memory_block(0x100, body)
BD = TOP * 256 + 6
m.set_memory_block(0, bytes([0xC3, 0, 0, 0, 0, 0xC3, BD & 255, BD >> 8]))
m.set_memory_block(BD, bytes([0xC9]))
tail = (' ' + line.upper()) if line else ''
m.set_memory_block(0x80, bytes([len(tail)]) + tail.encode('latin1') + b'\r')
def fcbname(w):
    w = w.upper(); d = 0
    if len(w) > 1 and w[1] == ':': d = ord(w[0]) - 64; w = w[2:]
    n, _, e = w.partition('.')
    return bytes([d]) + n[:8].ljust(8).encode('latin1') + e[:3].ljust(3).encode('latin1')
ws = line.split()
m.set_memory_block(0x5C, (fcbname(ws[0]) if ws else b'\0' + b' ' * 11) + bytes(24))
m.set_memory_block(0x6C, (fcbname(ws[1]) if len(ws) > 1 else b'\0' + b' ' * 11))

text = []; files = {}; dma = [0x80]; checks = {'bdos': 0, 'bad': []}
def fname(fcb):
    n = bytes(mem[fcb + 1:fcb + 9]).decode('latin1').strip(); e = bytes(mem[fcb + 9:fcb + 12]).decode('latin1').strip()
    return n + ('.' + e if e else '')
def find(name):
    for f in os.listdir(DIR):
        if f.upper() == name.upper(): return os.path.join(DIR, f)
    return None
def bdos():
    c = m.c; de = m.de; e = m.e; a = 0
    checks['bdos'] += 1
    if 'log' in opt and c not in (2, 6, 11): sys.stderr.write('BDOS %d DE=%04X %r\n' % (c, de, fname(de) if c in (15, 16, 19, 20, 21, 22, 23, 33, 35, 17, 18) else ''))
    if not m.iff1: checks['bad'].append('BDOS %d with interrupts off' % c)
    if not (S['IOSTK'] - 0x100 <= m.sp <= S['IOSTK']): checks['bad'].append('BDOS %d with SP %04X' % (c, m.sp))
    if c == 2: text.append(chr(e))
    elif c == 1:
        a = typed.pop(0) if typed else 13; text.append(chr(a))
    elif c == 6:
        if e == 0xFF: a = typed.pop(0) if typed else 0
        elif e == 0xFE: a = 0xFF if typed else 0
        else: text.append(chr(e))
    elif c == 9:
        p = de
        while mem[p] != 0x24: text.append(chr(mem[p])); p += 1
    elif c == 10:
        mx = mem[de]; got = []
        while typed and len(got) < mx:
            ch = typed.pop(0)
            if ch in (13, 10): break
            got.append(ch)
        mem[de + 1] = len(got)
        for i, ch in enumerate(got): mem[de + 2 + i] = ch
        text.append(bytes(got).decode('latin1')); text.append('\r')
    elif c == 11: a = 0xFF if typed else 0
    elif c in (14, 13, 32): a = 0
    elif c == 25: a = 0
    elif c == 26: dma[0] = de
    elif c == 15:
        p = find(fname(de))
        if p is None: a = 0xFF
        else: files[de] = {'data': bytearray(open(p, 'rb').read()), 'pos': 0, 'path': p, 'w': False}
    elif c == 22:
        p = os.path.join(DIR, fname(de)); files[de] = {'data': bytearray(), 'pos': 0, 'path': p, 'w': True}
    elif c == 16:
        f = files.pop(de, None)
        if f is None: a = 0xFF
        elif f['w']: open(f['path'], 'wb').write(bytes(f['data']))
    elif c == 19:
        p = find(fname(de))
        if p is None: a = 0xFF
        else: os.remove(p)
    elif c == 20:
        f = files.get(de)
        if f is None or f['pos'] >= len(f['data']): a = 1
        else:
            rec = bytes(f['data'][f['pos']:f['pos'] + 128]).ljust(128, b'\x1a'); f['pos'] += 128
            for i in range(128): mem[dma[0] + i] = rec[i]
    elif c == 21:
        f = files.get(de)
        if f is None: a = 0xFF
        else: f['data'] += bytes(mem[dma[0]:dma[0] + 128])
    elif c == 33:
        f = files.get(de); n = mem[de + 33] | mem[de + 34] << 8
        if f is None or n * 128 >= len(f['data']): a = 1
        else:
            rec = bytes(f['data'][n * 128:n * 128 + 128]).ljust(128, b'\x1a'); f['pos'] = n * 128 + 128
            for i in range(128): mem[dma[0] + i] = rec[i]
    elif c == 23:
        p = find(fname(de))
        if p is None: a = 0xFF
        else: os.rename(p, os.path.join(DIR, fname(de + 16)))
    elif c in (17, 18):
        import fnmatch
        if c == 17:
            pat = bytes(mem[de + 1:de + 12]).decode('latin1')
            def ok(f):
                n, _, e = f.upper().partition('.')
                if len(n) > 8 or len(e) > 3: return False
                t = n.ljust(8) + e.ljust(3)
                return all(pc == '?' or pc == tc for pc, tc in zip(pat, t))
            files['search'] = [f for f in sorted(os.listdir(DIR)) if ok(f)]
        lst = files.get('search', [])
        if not lst: a = 0xFF
        else:
            f = lst.pop(0); n, _, e = f.upper().partition('.')
            ent = bytes([0]) + n.ljust(8).encode('latin1') + e.ljust(3).encode('latin1') + bytes(20)
            for i in range(32): mem[dma[0] + i] = ent[i]
    elif c == 35:
        p = find(fname(de)); n = (os.path.getsize(p) + 127) // 128 if p else 0
        mem[de + 33] = n & 255; mem[de + 34] = n >> 8; mem[de + 35] = 0
    else: checks['bad'].append('BDOS %d not modelled' % c)
    m.a = a; m.hl = a

m.set_breakpoint(BD); m.set_breakpoint(0)
YLD = S.get('c_yld')
if YLD: m.set_breakpoint(YLD + 11)                      # (its DI: the interrupts were on just before)
m.pc = 0x100; m.sp = TOP * 256 - 2; m.iff1 = 1; m.iff2 = 1
total = 0; done = False; yields = 0
while total < MAXT and not done:
    m.ticks_to_stop = 2000000
    ev = m.run()
    total += 2000000 - m.ticks_to_stop
    if m.halted: break
    if ev & m._BREAKPOINT_HIT:
        if m.pc == 0: done = True; break
        if m.pc == BD or (YLD and m.pc == YLD + 11):
            if 'irq' in opt:                           # an interrupt here: 6 bytes pushed at SP, then popped
                for i in range(1, 7): mem[(m.sp - i) & 0xFFFF] = 0xE5
            if m.pc == BD: bdos()
            else:
                yields += 1
                if not (S['IOSTK'] - 0x100 <= m.sp <= S['IOSTK']): checks['bad'].append('yield with SP %04X' % m.sp)
        m.step_over_breakpoint()
V = S['VARS']
w = lambda o: mem[V + o] | mem[V + o + 1] << 8
regs = dict((n, w(2 * i)) for i, n in enumerate(['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']))
regs.update(dict((n, w(0x10 + 2 * i)) for i, n in enumerate(['es', 'cs', 'ss', 'ds'])))
af = m.alt_af; F = af & 0xFF; A = af >> 8
par = bin(A).count('1') % 2 == 0
flags = (F & 1) | (4 if par else 0) | (F & 0x10) | (F & 0x40) | (F & 0x80) | (0x800 if F & 4 else 0) | (0x400 if mem[V + 0x2B] else 0)
GL = mem[S['C_GL']]; NL = mem[S['C_NL']]
segout = (bytes(mem[GL * 256:(GL + NL) * 256]) + bytes(65536))[:65536]
# <--- CHANGED (20261212)  the image is the .COM doubled at a fixed place: its words still h_xl's are not laid out
lb = mem[S['C_LB']] | mem[S['C_LB'] + 1] << 8; clen = mem[S['C_CLEN']] | mem[S['C_CLEN'] + 1] << 8
i0 = lb + 0x200; laid = sum(1 for k in range(clen) if (mem[i0 + 2 * k] | mem[i0 + 2 * k + 1] << 8) != S['h_xl'])
res = {'plat': 'cyb', 'ended': done, 'tstates': total, 'seconds': total / 4e6, 'text': ''.join(text), 'regs': regs, 'flags': flags,
       'result': {}, 'segsum': sum(segout) & 0xFFFFFFFF, 'memory': NL * 256, 'sp0': NL * 256 - 2,
       'image': {'com': clen, 'at': i0, 'bytes': 2 * clen, 'laidout': laid},
       'bdos': checks['bdos'], 'yields': yields, 'bad': checks['bad']}
if not done: res['result']['trap'] = 'did not end (pc %04X)' % m.pc
if checks['bad']: res['result']['trap'] = checks['bad'][:5]
if opt.get('json'):
    json.dump(res, open(opt['json'], 'w'), indent=1)
    open(opt['json'].replace('.json', '.seg'), 'wb').write(segout)
print(json.dumps({k: v for k, v in res.items() if k != 'text'}))
print('text: ' + repr(res['text']))
