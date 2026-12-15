# NATIVE86 in a CyborgOS slot: N86.CYB

2026-12-11. One engine, as a CyborgOS program, that loads an 8086 .COM from a CyborgOS drive
and runs it by the RET-walk:

```
1> N86 HELLO
Hello from an 8086 .COM, run natively on the Z80!
1> N86 EDLIN LETTER.TXT
New file
*1I
     1:*Dear Bill,
     2:*^Z
*E
1> TYPE LETTER.TXT
Dear Bill,
```

`N86 PROG[.COM] [the program's command tail]`. EDLIN above is MS-DOS 1.25's own, as Microsoft
published it: nothing of it was built here.

It is a slot's program like any other: it runs on every machine CyborgOS does (it asks only
the BDOS), beside the other slots, and `KILL` ends it.

## How it differs from the CPC and Next builds

| | CPC / Next (`mk86.js prog.com`) | CyborgOS (`mk86.js --cyb`) |
|---|---|---|
| The image | laid out on the PC for one program (packed, with a map), built into its disc / NEX | the .COM doubled at a fixed place, laid out on the Z80 as the program runs |
| The engine | one copy in each program | one N86.CYB; the programs are plain .COM files |
| The 8086's memory | 64K of expansion RAM through a window | what the slot has left after the image: 45K less 2 x the .COM |
| The opcode's word | the handler's address (mk86.js) | the handler's address (HTAB) |
| DOS | text out | the console, files by handle and by FCB, onto the BDOS |
| SMC build | yes | no: the 8086's writes go to its memory only |

## The slot's memory

```
&0100        JP c_start
&0200-&10FF  the fixed pages: the variables, the shadow return stack, the ModR/M tables, GPT
             (the 8086's pages), CLS (each opcode's class), HTAB (each opcode's handler), io's
             stack, three files, a line
&1100-&3CFF  the engine
then, worked out when the .COM is loaded (L = its length in whole records):
  the image    2 x L and a page: the .COM doubled, a word for each of its bytes
  the 8086's memory, up to the BDOS: the PSP, the .COM at &0100, its data, its stack
```

For an 8K .COM with the BDOS at &EF00: the image &3D00-&7DFF (16K and its end page), the 8086's
memory &7E00-&EEFF (28K: the PSP, the 8K, 20K of data and stack).

The 8086 has one block from offset 0, as DOS gives a .COM when less than 64K is free: SP starts
at its top less 2 (a word of 0 there: RET ends the program), the PSP's word at 2 is its end
and at 6 its size. An access outside it stops the program (`[N86: outside its memory: XXXX]`).
Segment registers are kept and added in, but everything is taken within the one 64K.

A .COM of up to about 14K runs (test/far.asm: 13.8K, code at both its ends): it needs 3 x its
length, a page for the PSP and 2 pages at least for data and stack, in the 45K the engine and
the BDOS leave. "The .COM is too big for a slot" otherwise.

## The image: the .COM doubled at a fixed place (2026-12-12)

The word of the 8086's byte at IP is at C_LB + 2 x IP (C_LB: the image's start less &0200). So:

- a branch's target, where RET and CALL / JMP r/m go (`map_find`), and a CALL's return IP are
  a shift and an add: there is no map, and no extra word for CALL r/m (the return is worked
  out from SP);
- the single-byte .COM in the 8086's memory is what the program reads; the image is only walked.

An instruction's words: its opcode's is its handler's address (from HTAB), each other byte's has
the byte as its high byte, with the same pre-baked forms as the PC build in the same words (a
branch's operand word is its target's word's address; CALL rel16's two are the target and the
return IP).

It is still laid out as it runs. When the .COM is loaded every word is `h_xl`'s address. The
first time the walk gets to such a word, `h_xl` works out its IP from SP and `xlate` lays out
from there to the end of the run - an instruction that never falls through (JMP, RET, INT 20h,
INT 21h after AH = 4Ch, HLT, JMP r/m) or one laid out already, which the walk just carries on
into - then the walk goes on at the same word. A branch to somewhere not laid out needs nothing
special: its target's word is `h_xl`'s until it is first taken. So only what runs is laid out,
with no guessing at tables or pointers, and data is never taken for code unless code falls into
it. After the last byte is a page of `h_end`'s words: code that runs off the end stops there.

Before 2026-12-12 the image was packed (only what was laid out took room) with a map of 2 bytes
for each byte of the .COM beside it: 4.5 x the .COM's length in all, about 8K of .COM at most.

Not handled: two instructions that share bytes (a jump into the middle of one laid out).

## Interrupts

The 8086's instructions run with the Z80's SP in the image, so the slot's interrupts are off
while they do. They are let in on io's stack every 64th taken branch (`c_yld`) and in every BDOS
call, so CyborgOS's clock, its keys and the other slots carry on. `tools/runcyb.py --irq` makes
an interrupt at each of those places and checks SP is on io's stack.

## DOS and BIOS calls

Onto CyborgOS's BDOS (its numbers in brackets):

- INT 20h; INT 21h 00, 4C: the end (open files are closed first).
- The console: 01 a key, shown [1]; 02, 06 a character [2]; 06 DL = FF, 07, 08 a key [6]; 09 a
  text to `$`; 0A a line; 0B is a key waiting [11]; 0C then 01 / 06 / 07 / 08 / 0A.
  A line is taken key by key, so the control keys are DOS's: Backspace and DEL rub out, ESC
  starts again, Control + Z goes in (EDLIN's end of insert), Control + C goes to the program's
  INT 23h handler if it set one (25h) - as a jump - else ends the program.
- Files by handle: 3C create [19, 22], 3D open to read [15, 35], 3E close [16], 3F read [33],
  40 write [21], 41 delete [19], 42 move (read files), 56 rename [23], 44 AL = 0. Handles 0-2
  are the console; three files at once (5-7).
- Files by FCB (DOS 1): 0F open, 10 close, 11 / 12 search [17, 18], 13 delete, 14 / 15 read /
  write the next record, 16 create, 17 rename, 21 / 22 random read / write, 23 size, 24 set
  random, 27 / 28 block read / write, 29 parse a name, 1A / 2F the DTA. The record size is the
  FCB's (128 after an open; 1 gives bytes).
- The rest: 0E, 19 the drive [14, 25]; 25, 35 vectors (only INT 23h is kept); 26 a PSP copied;
  2A, 2C a fixed date and time; 30 version 5.0; 51, 62 the PSP's segment; 37 `/`; 48 fails; 4A, 0D, 2E, 33 nothing.
- INT 10h: 0E a character, 0F mode 3 (80 x 25), the rest nothing. INT 16h: 00 a key, 01 is one
  waiting. INT 11h, 12h, 1Ah: fixed answers.

Anything else stops the program with `[N86: INT nn AH nn]`.

A file is CP/M's: whole records of 128. Its size is its records x 128 less the &1A that fill
its last record; a file written is filled with &1A. Reading is by the BDOS's random read (the
record the byte is in), so a read file can be moved about in; writing is in order only (at the
file's end).

## What it doesn't do

- .EXE files; far CALL / JMP / RET; more than one segment of memory; IN / OUT; INT other than
  those above (no IRET); self-modifying code (a program that writes over code it then runs).
- 80186 and later instructions (PUSH imm, shifts by an immediate, PUSHA ...): "no handler".
- 4E / 4F (find by name), 45 / 46 (handle copies: MS-DOS 2's MORE wants them), 1C, 36 and the
  like (the disc's shape: CHKDSK).

## Tests

`sh tools/testcyb.sh` (PYREF: the python that has unicorn): N86.CYB built, then on a model of a
slot (`tools/runcyb.py`: a Z80, 64K, the BDOS calls it uses answered from a folder):

- hello, arith, kernel, sieve, calls, far (a 13.8K .COM): loaded by N86 from the folder, against the reference
  (unicorn) on the text, every register, the defined flags and the memory from &0100: all match.
- cybdos (`test/cybdos.asm`): the handle calls and the line input.
- MS-DOS 1.25's EDLIN (a file made, a line rubbed out, ^Z, Control + C, saved; then opened
  again, a line deleted), COMP (two files: "Compare error at offset 8") and DEBUG (H, D, R, Q):
  their text against `test/cyb/*.txt`.

Speed on the model at 4MHz (8086 instructions a second): kernel 14,646, sieve 15,140, calls
10,129, arith 7,775 - the PC build's figures or a little over (no window to move).

Under CyborgOS itself: its regression (`tools/regress/cosregress.js`: n86_hello, n86_edlin,
n86_debug, n86_kill) runs N86.CYB from its discs on the CPC builds (C2 and C0), and
`msxregress.js` (n86) from the card's N86 folder on the MSX build.

`discs/cyborgos/` has N86.CYB as built, with its N86.ASM and N86.sym.
