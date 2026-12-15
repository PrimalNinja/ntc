# tools/ref86.py - the reference: the same .COM on a real x86 core (unicorn, 16-bit mode) set up
# the way NATIVE86 starts it (segment &1000 for CS DS ES SS, IP &0100, SP &FFFE, the PSP's INT 20h
# at 0, the registers 0) with the same DOS calls (INT 20h; INT 21h 02 06 09 0B 30 4C). Counts the
# instructions run; gives the registers, flags, the segment and the text.
# (c) 2026 Cyborg Unicorn Pty Ltd
#   python3 tools/ref86.py prog.com [--json=out.json] [--sp=N]
import sys, json
from unicorn import *
from unicorn.x86_const import *

args = [a for a in sys.argv[1:] if not a.startswith('--')]
opt = dict((a[2:].split('=') + [''])[:2] for a in sys.argv[1:] if a.startswith('--'))
com = open(args[0], 'rb').read()
if 'records' in opt: com = com + b'\x1a' * (-len(com) % 128)     # <--- NEW (20261211: as CP/M keeps a file: whole records, &1A to the end)
SEG = 0x1000; BASE = SEG * 16
mu = Uc(UC_ARCH_X86, UC_MODE_16)
mu.mem_map(0, 0x110000)
img = bytearray(65536); img[0] = 0xCD; img[1] = 0x20; img[0x81] = 13
img[0x100:0x100 + len(com)] = com
mu.mem_write(BASE, bytes(img))
for r in (UC_X86_REG_CS, UC_X86_REG_DS, UC_X86_REG_ES, UC_X86_REG_SS): mu.reg_write(r, SEG)
mu.reg_write(UC_X86_REG_SP, int(opt.get('sp', '0xFFFE'), 0)); mu.reg_write(UC_X86_REG_IP, 0x100)   # <--- CHANGED (20261211: --sp=N, CyborgOS's N86 starts SP at the top of the memory it has)
mu.reg_write(UC_X86_REG_EFLAGS, 0x0202)
text = []; state = {'n': 0, 'exit': None}

trace = []
TR = opt.get('trace')
def code(uc, addr, size, ud):
    state['n'] += 1
    if TR and len(trace) < 200000:
        trace.append((addr - BASE, [uc.reg_read(r) for r in (UC_X86_REG_AX, UC_X86_REG_CX, UC_X86_REG_DX, UC_X86_REG_BX, UC_X86_REG_SP, UC_X86_REG_BP, UC_X86_REG_SI, UC_X86_REG_DI)], uc.reg_read(UC_X86_REG_EFLAGS)))
    if addr == BASE:					# (RET to 0: the PSP's INT 20h)
        state['exit'] = 0; state['n'] -= 1; uc.emu_stop()

def intr(uc, no, ud):
    ax = uc.reg_read(UC_X86_REG_AX); ah = ax >> 8
    if no == 0x20: state['exit'] = 0; uc.emu_stop(); return
    if no != 0x21: state['exit'] = ('int', no); uc.emu_stop(); return
    dx = uc.reg_read(UC_X86_REG_DX)
    if ah == 2 or (ah == 6 and dx & 0xFF != 0xFF):
        text.append(chr(dx & 0xFF)); uc.reg_write(UC_X86_REG_AX, (ax & 0xFF00) | (dx & 0xFF))
    elif ah == 6:
        uc.reg_write(UC_X86_REG_AX, ax & 0xFF00); uc.reg_write(UC_X86_REG_EFLAGS, uc.reg_read(UC_X86_REG_EFLAGS) | 0x40)
    elif ah == 9:
        ds = uc.reg_read(UC_X86_REG_DS); p = dx
        while True:
            c = uc.mem_read(ds * 16 + p, 1)[0]
            if c == 0x24: break
            text.append(chr(c)); p = (p + 1) & 0xFFFF
        uc.reg_write(UC_X86_REG_AX, (ax & 0xFF00) | 0x24)
    elif ah == 0x4C: state['exit'] = ax & 0xFF; uc.emu_stop()
    elif ah == 0x30:
        uc.reg_write(UC_X86_REG_AX, 5); uc.reg_write(UC_X86_REG_BX, 0); uc.reg_write(UC_X86_REG_CX, 0)
    elif ah == 0x0B: uc.reg_write(UC_X86_REG_AX, ax & 0xFF00)
    else: state['exit'] = ('int21', ah); uc.emu_stop()

mu.hook_add(UC_HOOK_CODE, code)
mu.hook_add(UC_HOOK_INTR, intr)
try:
    mu.emu_start(BASE + 0x100, 0x110000, count=200000000)
except UcError as e:
    state['exit'] = ('error', str(e))
names = [('ax', UC_X86_REG_AX), ('cx', UC_X86_REG_CX), ('dx', UC_X86_REG_DX), ('bx', UC_X86_REG_BX), ('sp', UC_X86_REG_SP),
         ('bp', UC_X86_REG_BP), ('si', UC_X86_REG_SI), ('di', UC_X86_REG_DI), ('es', UC_X86_REG_ES), ('cs', UC_X86_REG_CS),
         ('ss', UC_X86_REG_SS), ('ds', UC_X86_REG_DS)]
regs = dict((n, mu.reg_read(r)) for n, r in names)
segout = bytes(mu.mem_read(BASE, 65536))
res = {'instructions': state['n'], 'exit': state['exit'], 'regs': regs, 'flags': mu.reg_read(UC_X86_REG_EFLAGS) & 0xFFFF,
       'text': ''.join(text), 'segsum': sum(segout) & 0xFFFFFFFF}
if TR: json.dump(trace, open(TR, 'w'))
if opt.get('json'):
    json.dump(res, open(opt['json'], 'w'), indent=1)
    open(opt['json'].replace('.json', '.seg'), 'wb').write(segout)
print(json.dumps({k: v for k, v in res.items() if k != 'text'}))
print('text: ' + repr(res['text']))
