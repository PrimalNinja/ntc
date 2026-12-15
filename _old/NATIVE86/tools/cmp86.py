# tools/cmp86.py ref.json run.json [from] - a NATIVE86 run against the reference: the text, the
# registers, the flags (CF PF ZF SF OF DF; AF left out), the 64K segment; the speed
# (c) 2026 Cyborg Unicorn Pty Ltd
import sys, json
r = json.load(open(sys.argv[1])); n = json.load(open(sys.argv[2]))
rs = open(sys.argv[1].replace('.json', '.seg'), 'rb').read(); ns = open(sys.argv[2].replace('.json', '.seg'), 'rb').read()
bad = []
if r['text'] != n['text']: bad.append('text: %r / %r' % (r['text'][:200], n['text'][:200]))
for k, v in r['regs'].items():
    if n['regs'][k] != v: bad.append('%s %04X / %04X' % (k, v, n['regs'][k]))
M = 0x0CC5
if (r['flags'] & M) != (n['flags'] & M): bad.append('flags %04X / %04X' % (r['flags'] & M, n['flags'] & M))
FROM = int(sys.argv[3], 0) if len(sys.argv) > 3 else 0     # <--- NEW (20261211: the segment from this offset - CyborgOS's N86 has its own PSP)
diff = [i for i in range(FROM, 65536) if rs[i] != ns[i]]
if diff: bad.append('segment: %d bytes differ, first at %04X (%02X / %02X)' % (len(diff), diff[0], rs[diff[0]], ns[diff[0]]))
if n.get('result', {}).get('trap'): bad.append('trap %r' % n['result']['trap'])
name = sys.argv[2].split('/')[-1].replace('.json', '')
ips = r['instructions'] / n['seconds'] if n['seconds'] else 0
print('%-14s %s  %d 8086 instructions, %.3f s (%d T) = %d per second  %s' % (name, 'OK  ' if not bad else 'FAIL', r['instructions'], n['seconds'], n['tstates'], ips, ' | '.join(bad)))
