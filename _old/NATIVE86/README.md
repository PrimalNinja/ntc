# NATIVE86

8086 code run natively on a Z80, by the RET-walk in docs/DESIGN.md: the 8086 program's bytes are
doubled into 16-bit words, Z80 SP walks them, and each RET lands in the handler for that 8086
opcode. No fetch and no decode: an opcode's word is its handler's address, every other byte's word
has the byte as its high byte (since 2026-12-12: before, an opcode's word was &NN00 and a stub at
every page jumped to the handler). Built for the Amstrad CPC (an expansion of 512K or more) and the ZX Spectrum
Next. The vCPC has the CPC's memory model (its gate array banking up to 4MB), so it runs the CPC
build; its text output there needs the vCPC terminal's call in place of drawing on the CPC's
screen (docs/PHASE1.md, 5).

(c) 2026 Cyborg Unicorn Pty Ltd

## CyborgOS: N86.CYB (2026-12-11)

A third build: one engine as a CyborgOS program, `N86 PROG.COM`, that loads an 8086 .COM from
a CyborgOS drive, lays its image out itself as the program runs, and maps its DOS calls onto
CyborgOS's BDOS (the console, files by handle and by FCB). It runs MS-DOS 1.25's own EDLIN,
COMP and DEBUG. `node tools/mk86.js --cyb` builds build/cyb/N86.CYB; `sh tools/testcyb.sh`
tests it. Since 2026-12-12 its image is the .COM doubled at a fixed place (IP's word at the
image + 2 x IP), so there is no map: a .COM of up to about 14K runs in the slot's one 64K. All
of it: docs/CYBORGOS.md. The rest of this page is the CPC and Next builds.

## What it runs

8086 .COM programs (the tiny model: CS = DS = ES = SS), started the way DOS starts one: the
segment's PSP with INT 20h at 0, SP &FFFE, IP &0100. DOS calls: INT 20h, INT 21h AH 02, 06
(output), 09, 0B, 30, 4C. Text goes to the screen (CPC: mode 1, 40 x 25; Next: the ULA, 32 x 24).

The 8086 instruction set is there apart from: far CALL / JMP / RET (9A, EA, CA, CB, FF /3 /5),
INT n other than 20h / 21h, IRET, IN / OUT, the 8087's ESC (D8-DF); WAIT is a no-op, LOCK is
ignored. An opcode with no handler stops the program with "no handler for NN at XXXX".

8086 behaviour is followed where it differs from later CPUs: PUSHF stores bits 12-15 as 1, PUSH SP
pushes SP after the decrement, shift counts are not masked. There is no prefetch queue: a write to
the next instruction takes effect at once.

## Two builds

- **no-SMC** (the default, the faster): the 8086's writes go to its memory only; the image is fixed.
- **SMC** (`--smc`: NAMES.DSK / NAMES.NEX): a write to the program's code also changes the image -
  an operand byte, an opcode (one of the window's: its handler's address), a branch's
  displacement (the target re-baked to its physical address). Every gap in the code is decoded
  too, so code only a changed branch reaches is there. About 10-35% slower (more where variables
  sit between the code).

## Building

    node tools/mk86.js prog.com [--name=NAME] [--cpc] [--next] [--smc]

makes build/name/NAME.DSK (CPC) and build/name/NAME.NEX (Next); with --smc, build/name_smc. Needs
sjasmplus (SJASMPLUS names it, else the path at the top of tools/mk86.js) and node; nasm for the tests.

- CPC: `RUN"NAME` on a CPC with 576K or more (or the vCPC). The disc's N86BOOT.BIN puts the code in
  expansion bank 0 for now, the program's segment in bank 1 (linear &10000 on), the map in bank
  2's second block (the SMC build's byte map in bank 3), then takes over the machine and copies
  the code into main RAM. "Needs 576K" if bank 2 isn't there.
- Next: load NAME.NEX.

## How it is laid out

- **The code**: 64K less the data window. CPC: main RAM's &0000-&3FFF and &8000-&FFFF (the screen
  is main RAM's &4000, shown by the CRTC while the window covers it for the Z80); Next: pages
  32-39 in slots 0-7, slot 2 the window. No stubs (since 2026-12-12): an opcode's word in the
  image is its handler's address, put there by tools/mk86.js. The engine (src/n86.asm, about 7K)
  is in blocks of up to 256 bytes that tools/mk86.js packs into the pages. The doubled image
  fills what is left: CPC about 38K of words, Next about 46K (about 19K / 23K of 8086 code).
- **Fixed pages** (no code, no image): &0F (the 8086 registers and the engine's variables),
  &D8-&DF (the font, io, the ModR/M tables), &F1 (the shadow return stack), &F2-&F3 (HTAB: every
  opcode's handler, which the SMC build patches a changed opcode's word from), &F4 (256 NOPs that
  run on to JP h_bad at &F500: an opcode with no handler has the word &F4NN, so the message can
  name it), and the window's (CPC &40-&7F, Next &40-&5F).
- **The data aperture** is 1:1: seg x 16 + offset, over 16K blocks (CPC) / 8K pages (Next) of the
  expansion RAM, in the window at &4000. The window stays on the block last used: an access in the
  same segment and block as the last is a compare and a load or store, nothing else (no linear
  address, no switch); another block costs the linear address, the block's lookup and one OUT.
  The 8086 sees up to 1MB.
- **The 8086 flags** live in AF': F' is the Z80 flags of the last result (C = CF, Z = ZF, S = SF,
  P/V = OF, H = AF) and A' the result's low byte (PF is its parity, worked out only when asked
  for). An ADD is the Z80's ADD and an EX AF,AF'; a Jcc is EX AF,AF', a jump on the Z80's
  condition and EX AF,AF' back.
- **The thread is SP**: handlers never CALL or PUSH. Their operands are the next image words (POP);
  their subroutines return through IX, IY or a patched JP.

### The image

- Each 8086 byte is a word: the byte as the high byte, &00 as the low.
- A Jcc / LOOP / JCXZ / JMP's target operand is the target's physical address (taken: LD SP,HL;
  RET).
- CALL rel16's two operand words are the target (physical) and the return (the guest IP, which is
  what it pushes). CALL r/m gets one extra word, the return.
- Where a page's free part ends, a GOTO (h_goto's address, then the next part's).
- Instructions are found by recursive descent from &0100, plus the targets of CALL / JMP through a
  table and the immediate words that point at code, kept if they decode cleanly and don't
  overlap.
- RET: the shadow return stack's top (guest IP, physical) if it is the address popped, else the
  map (guest IP -> physical, sorted: binary search, in its own expansion block put in the window
  while it is searched). The map holds the returns, the branch targets and the table targets
  (the SMC build: every instruction).

## Tests

    sh tools/test86.sh [test ...]

Each test in test/ is assembled (nasm, `cpu 8086`), built, run on the reference (tools/ref86.py:
unicorn, a real x86 core, set up the same way) and on both machines (tools/run86.py: the Z80 with
the CPC's banking or the Next's MMU), then compared: the text, every register, the defined flags,
the whole 64K segment.

- hello: DOS AH 09
- arith: the ALU, INC / DEC / NEG / NOT, shifts and rotates by 1 and CL, MUL / IMUL / DIV / IDIV,
  CBW / CWD / XCHG / LEA / XLAT, DAA / DAS / AAA / AAM / AAD, SAHF / LAHF / PUSHF / POPF, over
  pseudo-random operands, 300 rounds; each result and its defined flags summed into a table
- kernel: the proof kernel (docs/DESIGN.md open question 6): a 4K buffer checksummed 4 times
  (LODSB, ADD, ADD, LOOP), a REP MOVSW and a REPNE SCASB
- sieve: the BYTE sieve, 3 passes (1899 primes)
- calls: recursion (fib 15), RET n, CALL through a table, a jump table, every Jcc on a set of
  flag states, LOOPZ / LOOPNZ / JCXZ, segment overrides, LES / LDS, REPE CMPSB
- smc (the SMC build): an immediate changed, an opcode changed to the window's INC / DEC in a
  loop, a short jump's target changed (to code nothing else reaches), a CALL's target changed, a
  loop bumping its own ADD's immediate

All match the reference on both machines (the first five in both builds). The CPC discs were
also run in Caprice32 (576K, from `RUN"`), with the same output; the NEXs from the NEX file
itself in the Next model (--boot).

- tools/dbg86.sh TEST [cpc|next]: a run traced against the reference's, to the first difference
- tools/run86.py ... --prof: the time by handler; --cpc4: the CPC's timing (each instruction
  rounded up to 4 T-states); --boot (Next): from the NEX itself; --png: the screen at the end

## Speed

8086 instructions a second (the reference's count, over the Z80's time):

| test   | CPC 4MHz no-SMC | CPC SMC | Next 28MHz no-SMC | Next SMC |
|--------|-----------------|---------|-------------------|----------|
| kernel | 12,619          | 11,358  | 102,975           | 92,207   |
| sieve  | 13,346          | 10,494  | 103,965           | 81,521   |
| calls  | 11,003          | 7,351   | 85,438            | 57,305   |
| arith  | 5,989           | 3,903   | 46,499            | 29,837   |

The Next columns are as of 2026-12-12 (no stubs: RET lands in the handler, not on a JP to it;
before: 98,311 / 87,625, 101,884 / 78,620, 83,912 / 56,615, 45,856 / 29,510). The CPC columns are
from before that and were not measured again.

The CPC columns have each instruction's T-states rounded up to 4 (the CPC's memory timing). At
the vCPC's 2000MHz the CPC build gives several million a second.

Where the time goes now (the kernel): the handlers' general paths for each form (the registers
in memory, the ModR/M's two registers found by tables), then the data aperture's hits. Next
steps in docs/PHASE1.md.

## Files

- src/n86.asm: the engine (the code); src/n86boot.asm: the CPC's boot; src/n86nex.asm: the NEX's
  loader
- tools/mk86.js: the builder; tools/x86dec.js: 8086 lengths and flow; tools/mkdsk.js: CPC discs
- tools/runcyb.py, testcyb.sh: CyborgOS's N86 on a model of a slot, its tests; test/cybdos.asm,
  test/cyb (the texts wanted), test/msdos (MS-DOS 1.25's EDLIN, COMP, DEBUG: Microsoft's, MIT)
- discs/cyborgos/N86.CYB: N86 as built
- tools/run86.py, ref86.py, cmp86.py, tdiff86.py, test86.sh, dbg86.sh: the tests;
  tools/cpcrun.py: Caprice32 runs
- test/: the tests (nasm); assets/font.bin: the CPC's font (also used on the Next)
- discs/cpc, discs/next: the tests built (NAMES.*: the SMC builds); screenshots/: their screens
- docs/DESIGN.md: the design notes; docs/PHASE1.md: what this first part settled
