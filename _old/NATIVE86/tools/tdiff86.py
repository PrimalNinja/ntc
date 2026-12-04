# tools/tdiff86.py ref.trace run.trace - where a NATIVE86 run first differs from the reference:
# each 8086 instruction's IP and the registers before it
# (c) 2026 Cyborg Unicorn Pty Ltd
import sys, json
a = json.load(open(sys.argv[1])); b = json.load(open(sys.argv[2]))
N = ['ax', 'cx', 'dx', 'bx', 'sp', 'bp', 'si', 'di']
# the run's trace has the prefixes as their own steps; the reference's doesn't: match by IP
j = 0
for i, (ip, regs, fl) in enumerate(a):
    while j < len(b) and b[j][0] != ip: j += 1
    if j >= len(b): print('the run ends before step %d (IP %04X)' % (i, ip)); break
    if any((regs[k] ^ b[j][1][k]) & 0x0FFF for k in range(8)):   # (PUSHF's bits 12-15: an 8086's are 1)
        print('step %d IP %04X: ' % (i, ip) + ' '.join('%s %04X/%04X' % (N[k], regs[k], b[j][1][k]) for k in range(8) if regs[k] != b[j][1][k]))
        print('previous IP %04X' % a[i - 1][0] if i else '')
        break
    j += 1
else: print('the same through %d steps' % len(a))
