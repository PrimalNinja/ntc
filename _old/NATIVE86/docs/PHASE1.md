# NATIVE86 - phase 1

(2026-12-12: the stubs at &NN00 are gone - an opcode's word in the image is its handler's address,
for every opcode as it was for the window's. Where this page says "stub" or "&NN00", read that.
README.md has the layout as it is now.)

What the first working build settled, against the open questions at the end of DESIGN.md, and
what comes next.

## The memory model

The code is 64K less the data window: on the CPC main RAM's &0000-&3FFF and &8000-&FFFF (C4-C7
configurations put a 16K expansion block between them), on the Next pages 32-39 with slot 2 the
window. The window stays on the block last used, so an access to the same block is a load or a
store: no switch. Its pages hold no stubs; the image's words for the opcodes there (CPC 40-7F,
Next 40-5F) are their handlers' addresses, pre-baked like the jumps.

Measured: leaving out the switch itself saved little (an OUT is 12 T-states); what cost was
working out seg x 16 + offset and finding the block for every access (about 180 T-states). That is
now done only when the segment or the block changes: the last access's segment and the offset at
the window's start (LA) are kept, and a hit is HL - LA in the window's size. With both, the kernel
went from 11,736 to 12,619 a second on the CPC, the sieve from 12,159 to 13,346.

## Self-modifying code: two builds

The no-SMC build (the default) keeps the image fixed: the 8086's writes go to its memory only.
The SMC build (--smc) does what DESIGN.md's Full-SMC variant says: every write goes to the data,
and when it lands in the program's code (CS's segment, between the code's first and last offsets),
the byte map (the expansion's: for each code byte its word in the image and its kind) says what to
change:

- an operand byte: the word's high byte
- an opcode: the word (&NN00, or the handler's address for the window's opcodes)
- a rel8 / rel16 byte: the branch's target worked out again from the data (the displacement as it
  now is) and its physical address put in the word, from the map (which in this build holds every
  instruction)

The SMC build also decodes every gap in the code, so code only a changed branch reaches is in the
image. test/smc changes an immediate, an opcode (NOP to INC / DEC in a loop), a short jump's
target (to code nothing else reaches), a CALL's target, and a loop's own ADD immediate; it
matches the reference. Cost: a write checks its segment and range (about 10% on the kernel), a
write into the code range looks up the byte map (arith keeps its variables between its code: 30%
slower).

Not covered: a write that turns a non-branch into a branch (its operand stays the raw byte), and
code written where the build decoded nothing (a buffer filled at run time and jumped to): that
needs the lazy run-time layout (next steps, 7).

## 1. Is f(guest address -> physical) a formula?

Not in this build, and it doesn't need to be. The image shares the code space with the stubs and
the engine's blocks, so it goes into the pages' free parts:

- Sequential flow: an instruction never splits across a free part; where one ends, a GOTO word
  pair (h_goto, the next part's address) carries the walk on. Forward flow costs nothing extra
  except at those joins.
- Direct branches: pre-baked at build time to physical addresses (Jcc / LOOP / JCXZ / JMP rel:
  the operand word is the target; taken = LD SP,HL; RET).
- Computed targets (RET, CALL / JMP r/m): a map, guest IP -> physical, sorted, searched by
  halves, in its own expansion block (put in the window while it is searched). Only the places
  control can come back to go in it: returns, branch targets, table and pointer targets.

A closed form is possible if the image gets banks of its own (each page: the stub, then fixed
slots, a sentinel at the end): f(ip) = page(ip / slots) + 3 + 2 x (ip mod slots), with
instructions kept from straddling by padding. That needs the instruction boundaries at build
time anyway (it's the same recursive descent), so the map stays the simpler answer while the
image fits one bank.

## 2. 8086 registers -> Z80

Phase 1 keeps the whole 8086 register file in memory (page &0F, fixed addresses: AX at &0F00 ...
DI at &0F0E). Register-to-register ALU and MOV forms go through 256-byte ModR/M tables (pages
&DC-&DF: each ModR/M byte's two registers' places), so they take no decoding. After the data
aperture's change these general paths are the biggest cost (the kernel's ADD r16, r16 is a
quarter of its time).

The Z80's alternate BC', DE', HL' are still free (the flags use only AF'): the next step is to pin
the three hottest 8086 registers there (CX for LOOP / REP, SI and DI for strings and indexing),
with EXX around their use.

## 3. The return address form

The guest's CS:IP form (correct for code that reads its own return address). CALL pushes the
guest IP on the 8086 stack and pushes (guest IP, physical) on a shadow return stack (64 entries,
page &F1). RET pops the guest IP and, when the shadow's top is that IP, jumps straight to its
physical address; otherwise (the stack was changed, or the shadow overflowed) it asks the map.
Any match is right: the map is a function, so a stale shadow entry with the same IP has the same
physical address.

## 4. The target model

Tiny (.COM) first. The segment registers are real, though: every data access is seg x 16 +
offset, over a block table that can cover 1MB, so DS / ES / SS changes (MOV, POP, LES, LDS) and
segment override prefixes work. CS can't change yet (far CALL / JMP / RET): that is the next
model, a code bank per code segment, switched like CyborgOS's slots (one OUT on the CPC; on the
Next, eight MMU writes).

## 5. Screen / devices

DOS text output only (INT 21h 02 / 06 / 09): on the CPC in mode 1 (40 x 25, main RAM's &4000), on
the Next on the ULA (32 x 24). No graphics yet. On the headless vCPC the text needs its terminal's
call in io (src/n86.asm: n_draw / n_scroll), in place of drawing on the CPC's screen.

## 6. The proof kernel

test/kernel.asm: a 4K buffer checksummed 4 times (LODSB, ADD, ADD, LOOP), then REP MOVSW and
REPNE SCASB: 100,769 8086 instructions.

- CPC (4MHz, each instruction rounded up to 4 T-states): 8.0 s, 12,619 a second (SMC: 11,358)
- Next (28MHz): 1.0 s, 98,311 a second (SMC: 87,625)

(Per 8086 instruction: about 320 T-states. DESIGN.md's estimate of 45-65K a second at 4MHz
assumed the registers pinned and the handlers specialised to the operands; here the registers
are in memory and each form has one general handler.)

## 7. The deployment guest

8086 .COM files. Tests: test/hello, arith, kernel, sieve, calls (both builds) and smc (the SMC
build) - all match a real x86 core (unicorn) on registers, flags, the 64K segment and the text,
on both machines.

## Next steps, by what they save

1. Specialised handlers for the hottest forms (ADD / SUB / CMP / MOV r16, r16 and r16, imm): a
   second RET dispatch on the ModR/M word (its low byte chosen at build time) straight to the
   form's code, instead of the general path and its tables.
2. Pin CX, SI, DI in BC', DE', HL'.
3. Put each hot handler at its own &NN00 (no stub JP: 10 T-states an instruction), the image in
   the other pages.
4. Fast paths for the common memory forms ([BX], [SI], [BP+d8], [disp16]) as for the register
   forms.
5. Handler stitching (DESIGN.md): a hot block's handlers copied in a row, the RETs between them
   gone.
6. More code: far calls, and programs bigger than one image (CPC about 19K of 8086 code, Next 23K) -
   a code space per code segment, switched like CyborgOS's slots.
7. A lazy path for an indirect target the build didn't find: decode and lay it out at run time.
