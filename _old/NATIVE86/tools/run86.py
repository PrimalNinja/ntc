# tools/run86.py - runs a built NATIVE86 program on a model of the machine: the Z80 (pip z80) with
# the CPC's gate array banking (main RAM + a 512K expansion: the C0, C2 and C4-C7 type
# configurations through port &7Fxx) or the Next's MMU (eight 8K slots through NextReg &50-&57),
# from the code bank's start (the boot is the real machine's: see the discs). Its io is caught
# (the characters, the exit), the T-states counted, and at the end the 8086 state is read back:
# the registers (the code bank's page &0F), the flags (AF'), the program's 64K segment.
# (c) 2026 Cyborg Unicorn Pty Ltd
#   python3 tools/run86.py build/NAME --plat=cpc|next [--max=Ttates] [--json=out.json] [--cpc4]
#   --cpc4: each instruction's T-states rounded up to a multiple of 4 (the CPC's memory timing; slow)
import sys, json, z80, os

args = [a for a in sys.argv[1:] if not a.startswith('--')]
opt = dict((a[2:].split('=') + [''])[:2] for a in sys.argv[1:] if a.startswith('--'))
D = args[0]; PLAT = opt.get('plat', 'cpc'); MAXT = int(float(opt.get('max', '4e9'))); CPC4 = 'cpc4' in opt
info = json.load(open(os.path.join(D, 'code_%s.json' % PLAT)))
S = info['syms']
code = open(os.path.join(D, 'code_%s.bin' % PLAT), 'rb').read()
seg = open(os.path.join(D, 'seg.bin'), 'rb').read()
segimg = bytearray(65536); segimg[:len(seg)] = seg

m = z80.Z80Machine()
K16 = 0x4000
store = {}
mapb = open(os.path.join(D, 'map_%s.bin' % PLAT), 'rb').read()
smf = os.path.join(D, 'smc_%s.bin' % PLAT)
smap = open(smf, 'rb').read() if os.path.exists(smf) else b''
if PLAT == 'cpc':
    # main RAM: the code at &0000-&3FFF and &8000-&FFFF, the screen at &4000; the expansion's bank
    # 1: the segment, bank 2: the scratch block and the map
    for n in range(4): store[('m', 0, n)] = bytearray(code[n * K16:(n + 1) * K16])
    store[('m', 0, 1)] = bytearray(K16)
    for b in range(8):
        for n in range(4): store[('x', b, n)] = bytearray(K16)
    for n in range(4): store[('x', 1, n)][:] = segimg[n * K16:(n + 1) * K16]
    store[('x', 2, 1)][:len(mapb)] = mapb
    for n in range(4): store[('x', 3, n)][:] = (smap + bytes(65536))[n * K16:(n + 1) * K16]
    SLOT = K16
    def config(bank, c):
        x = lambda n: ('x', bank, n)
        mm = lambda n: ('m', 0, n)
        return {0: [mm(0), mm(1), mm(2), mm(3)], 1: [mm(0), mm(1), mm(2), x(3)], 2: [x(0), x(1), x(2), x(3)],
                3: [mm(0), mm(3), mm(2), x(3)], 4: [mm(0), x(0), mm(2), mm(3)], 5: [mm(0), x(1), mm(2), mm(3)],
                6: [mm(0), x(2), mm(2), mm(3)], 7: [mm(0), x(3), mm(2), mm(3)]}[c]
    cur = config(0, 0)
else:
    K8 = 0x2000
    for p in list(range(32, 58)) + [10, 11]: store[p] = bytearray(K8)
    for n in range(8): store[32 + n][:] = code[n * K8:(n + 1) * K8]
    for n in range(8): store[40 + n][:] = segimg[n * K8:(n + 1) * K8]
    store[49][:] = mapb
    for n in range(8): store[50 + n][:] = (smap + bytes(65536))[n * K8:(n + 1) * K8]
    SLOT = K8
    cur = [32 + n for n in range(8)]
    nsel = [0]
    if 'boot' in opt:
        # from the NEX itself: its banks loaded (bank n = pages 2n, 2n + 1), the slots as the NEX
        # loader leaves them (ROM, bank 5, bank 2, bank 0), its PC and SP
        nex = open([os.path.join(D, f) for f in os.listdir(D) if f.endswith('.NEX')][0], 'rb').read()
        order = [5, 2, 0, 1, 3, 4, 6, 7] + list(range(8, 112)); at = 512
        for bk in order:
            if nex[18 + bk]:
                for h in range(2):
                    store[2 * bk + h] = bytearray(nex[at + h * K8: at + (h + 1) * K8])
                at += 0x4000
        for p in ('rom0', 'rom1', 0, 1, 4, 5, 10, 11):
            if p not in store: store[p] = bytearray(K8)
        cur = ['rom0', 'rom1', 10, 11, 4, 5, 0, 1]

mem = m.memory
for i, b in enumerate(cur): mem[i * SLOT:(i + 1) * SLOT] = store[b]

def remap(new):
    global cur
    for i in range(len(cur)):
        if new[i] != cur[i]:
            store[cur[i]][:] = mem[i * SLOT:(i + 1) * SLOT]
            mem[i * SLOT:(i + 1) * SLOT] = store[new[i]]
    cur = list(new)

def flush():
    for i, b in enumerate(cur): store[b][:] = mem[i * SLOT:(i + 1) * SLOT]

def out(port, v):
    if PLAT == 'cpc':
        if (port >> 8) & 0xFF in range(0x78, 0x80) and (v & 0xC0) == 0xC0:
            bank = ((0x7F - ((port >> 8) & 0xFF)) << 3) | ((v >> 3) & 7)
            remap(config(bank, v & 7))
    else:
        if port == 0x243B: nsel[0] = v
        elif port == 0x253B and 0x50 <= nsel[0] <= 0x57:
            nc = list(cur); nc[nsel[0] - 0x50] = v; remap(nc)
m.set_output_callback(out)
m.set_input_callback(lambda p: 0xFF)

text = []; result = {}
IO = S['nio_do']
m.set_breakpoint(IO)
TRACE = 'trace' in opt; trace = []
if TRACE:
    p2g = dict((p, g) for g, p in info['map'])
    for op in range(256): m.set_breakpoint(op * 256)
    hset = set(S[info['ops'][k]] for k in info['ops'] if 0x40 <= int(k) <= info['windowHi'])
    for a0 in hset: m.set_breakpoint(a0)
m.pc = S['start']; m.sp = 0x0F78
if PLAT == 'next' and 'boot' in opt:
    m.pc = nex[14] | nex[15] << 8; m.sp = nex[12] | nex[13] << 8
total = 0
PROF = 'prof' in opt; prof = {}
if PROF:
    import bisect
    labs = sorted((v, k) for k, v in S.items() if 0x100 <= v < 0x10000 and not k.startswith('__') and k.lower() == k)
    lkeys = [v for v, k in labs]
    def where(pc):
        if (pc & 0xFF) < 3: return '(stub)'
        i = bisect.bisect_right(lkeys, pc) - 1
        return labs[i][1] if i >= 0 else '?'
while total < MAXT:
    if CPC4 or PROF:
        ft = m.frame_tick; pc = m.pc
        m.ticks_to_stop = 1
        ev = m.run()
        t = (m.frame_tick - ft) % 100000
        if CPC4: t = (t + 3) & ~3
        total += t
        if PROF:
            w0 = where(pc); prof[w0] = prof.get(w0, 0) + t
    else:
        step = 2000000
        m.ticks_to_stop = step
        ev = m.run()
        total += step - m.ticks_to_stop
    if m.halted: break
    if ev & m._BREAKPOINT_HIT:
        if TRACE and ((m.pc & 0xFF) == 0 or m.pc in hset):
            g = p2g.get((m.sp - 2) & 0xFFFF)
            if g is not None:
                V = 0x0F00; mm = mem
                trace.append((g, [mm[V + i] | mm[V + i + 1] << 8 for i in range(0, 16, 2)], m.alt_af))
        if m.pc == IO:
            if m.a == 0: text.append(chr(m.e))
            elif m.a == 1: result['exit'] = m.e
            else: result['trap'] = {'what': m.a, 'd': m.d, 'e': m.e, 'hl': m.hl}
        m.step_over_breakpoint()
flush()
vbank = store[('m', 0, 0)] if PLAT == 'cpc' else store[32]
V = 0x0F00
w = lambda o: vbank[V + o] | vbank[V + o + 1] << 8
regs = dict((n, w(2 * i)) for i, n in enumerate(['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']))
regs.update(dict((n, w(0x10 + 2 * i)) for i, n in enumerate(['es', 'cs', 'ss', 'ds'])))
af = m.alt_af; F = af & 0xFF; A = af >> 8
par = bin(A).count('1') % 2 == 0
flags = (F & 1) | (4 if par else 0) | (F & 0x10) | (F & 0x40) | (F & 0x80) | (0x800 if F & 4 else 0) | (0x400 if vbank[V + 0x2B] else 0)
if PLAT == 'cpc': segout = b''.join(bytes(store[('x', 1, n)]) for n in range(4))
else: segout = b''.join(bytes(store[40 + n]) for n in range(8))
clk = 4e6 if PLAT == 'cpc' else 28e6
res = {'plat': PLAT, 'halted': bool(m.halted), 'tstates': total, 'seconds': total / clk, 'text': ''.join(text),
       'regs': regs, 'flags': flags, 'result': result, 'segsum': sum(segout) & 0xFFFFFFFF}
if TRACE: json.dump(trace, open(opt['trace'], 'w'))
if PROF:
    tot = sum(prof.values())
    for k, v in sorted(prof.items(), key=lambda x: -x[1])[:int(opt['prof'] or 25)]: print('%-12s %6.2f%%' % (k, 100.0 * v / tot))
if opt.get('json'):
    json.dump(res, open(opt['json'], 'w'), indent=1)
    open(opt['json'].replace('.json', '.seg'), 'wb').write(segout)
print(json.dumps({k: v for k, v in res.items() if k != 'text'}))
print('text: ' + repr(res['text']))
if opt.get('png'):
    # the screen at the end: the Next's ULA (bank 5), the CPC's mode 1 screen (main RAM &C000)
    from PIL import Image
    if PLAT == 'next':
        scr = bytes(store[10]) + bytes(store[11])
        im = Image.new('RGB', (256, 192))
        px = im.load()
        for y in range(192):
            a = ((y & 0xC0) << 5) | ((y & 7) << 8) | ((y & 0x38) << 2)
            for c in range(32):
                b = scr[a + c]; at = scr[0x1800 + (y >> 3) * 32 + c]
                ink = (205 if at & 0x40 == 0 else 255,) * 3 if at & 7 == 7 else (0, 0, 0)
                for i in range(8): px[c * 8 + i, y] = ink if b & (0x80 >> i) else (0, 0, 0)
        im = im.resize((512, 384), Image.NEAREST)
    else:
        scr = bytes(store[('m', 0, 1)])
        im = Image.new('RGB', (320, 200)); px = im.load()
        for y in range(200):
            a = (y >> 3) * 80 + (y & 7) * 0x800
            for c in range(80):
                b = scr[a + c]
                for i in range(4):
                    pen = ((b >> (7 - i)) & 1) | (((b >> (3 - i)) & 1) << 1)
                    px[c * 4 + i, y] = (255, 255, 255) if pen else (0, 0, 0)
        im = im.resize((640, 400), Image.NEAREST)
    im.save(opt['png'])
