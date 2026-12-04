; src/n86.asm - NATIVE86: 8086 code run natively on a Z80 by the RET-walk - the code bank's engine.
; (c) 2026 Cyborg Unicorn Pty Ltd
;
; The code bank is a whole 64K (a CPC expansion bank in a C2-type configuration, a Next's eight MMU
; slots). Every page &NN00 starts with a 3-byte stub, JP to the handler for 8086 opcode NN, so the
; doubled image word &NN00 (the opcode as the high byte, &00 as the filler) is its own handler's
; address: Z80 SP walks the image and RET is the dispatch. The image sits in the gaps of the
; pages (tools/mk86.js lays it out, and packs this engine's blocks round the stubs: each ;@block is
; at most 253 bytes and is put where it fits).
;
; Rules (the thread is SP): no CALL, PUSH or POP of a Z80 stack in a handler - POP only takes the
; next image word (an operand: its value in the high byte of the register pair, or a pre-baked
; 16-bit word). Subroutines return through IX (ea), IY (memory, io) or a patched JP.
; The 8086 flags live in AF' (F' = the Z80 flags of the last result: C = CF, Z = ZF, S = SF,
; P/V = OF, H = AF; A' = the result's low byte, its parity is PF).
;
; Guest memory (the data aperture) is 1:1: seg x 16 + offset over 16K (CPC) / 8K (Next) blocks of
; the expansion RAM, reached through a window at &4000 (BLKTAB maps each block). The window stays
; on the block last used: an access to the same block is a plain load or store, only another
; block costs a switch. The window's pages have no stubs: the image's words for opcodes 40-7F
; (CPC) / 40-5F (Next) are their handlers' addresses. On the CPC the code is main RAM's &0000-&3FFF
; and &8000-&FFFF (C4-C7 configurations put the window between them), the screen main RAM's
; &4000 (C0 while io draws on it); on the Next the code is pages 32-39, the window slot 2.

            ifdef   CPC
            device  NOSLOT64K
            endif
            ifdef   NEXT
            device  NOSLOT64K
            endif

; ---- the fixed places ----
VARS        equ     #0F00           ; page &0F: no stub (8086 0F is POP CS, not supported)
R_AX        equ     VARS + 0
R_CX        equ     VARS + 2
R_DX        equ     VARS + 4
R_BX        equ     VARS + 6
R_SP        equ     VARS + 8
R_BP        equ     VARS + 10
R_SI        equ     VARS + 12
R_DI        equ     VARS + 14
S_ES        equ     VARS + #10
S_CS        equ     VARS + #12
S_SS        equ     VARS + #14
S_DS        equ     VARS + #16
B_ES        equ     VARS + #18      ; each segment's base (seg x 16: 3 bytes, low first)
B_CS        equ     VARS + #1C
B_SS        equ     VARS + #20
B_DS        equ     VARS + #24
SEGP        equ     VARS + #28      ; the base (its low byte) the next memory access uses
OVR         equ     VARS + #29      ; a segment override prefix's base, 0 none
REPF        equ     VARS + #2A      ; &F3 REP/REPE, &F2 REPNE, 0 none
DFL         equ     VARS + #2B      ; the direction flag
WVAL        equ     VARS + #2C      ; (2) the value a write puts
EAOFF       equ     VARS + #2E      ; (2) the operand's offset (or its register's address)
SHP         equ     VARS + #30      ; (2) the shadow return stack's top
T1          equ     VARS + #32      ; (2) scratch
T2          equ     VARS + #34
T3          equ     VARS + #36
MRM         equ     VARS + #38      ; the ModR/M byte
R8TAB       equ     VARS + #39      ; (8) each 8-bit register's place: AL CL DL BL AH CH DH BH
TOFF        equ     VARS + #41      ; (2) a 16-bit access's offset
SPSAVE      equ     VARS + #43      ; (2) SP while a temporary stack is used
MCOUNT      equ     VARS + #45      ; (2) the map's entries
MLO         equ     VARS + #47
MHI         equ     VARS + #49
MKEY        equ     VARS + #4B
ENTRY       equ     VARS + #4D      ; (2) the image's entry (physical)
COMSEG      equ     VARS + #4F      ; (2) the program's segment
TPG         equ     VARS + #51
STRD        equ     VARS + #52      ; (2) a string op's step (+-1 / +-2)
SHOP        equ     VARS + #54      ; a shift's operation (0-7) and count
SHCNT       equ     VARS + #55
OLDA        equ     VARS + #56
DVH         equ     VARS + #57      ; (2) MUL/DIV scratch
DVL         equ     VARS + #59
DVQ         equ     VARS + #5B
DVS         equ     VARS + #5D      ; (2)
SPS2        equ     VARS + #5F      ; (2) SP while io runs (Next)
SSRC        equ     VARS + #62      ; a string op's source segment
OLDF        equ     VARS + #63      ; a shift's flags before
OLDAA       equ     VARS + #64
SIZE        equ     VARS + #65      ; a string op's size (1 / 2)
DSGN        equ     VARS + #66      ; IMUL / IDIV: the signs
TMPTOP      equ     #DB0E           ; a little stack for PUSH AF / POP AF moves of the flags (&DB0A-&DB0D)
BLKTAB      equ     VARS + #80      ; the data aperture's blocks (CPC: port, value x 64; Next: page x 128)
SHADOW      equ     #F100           ; page &F1 (no stub: F1 is not an 8086 opcode): 64 x (guest IP, physical)
MAPTAB      equ     #4000           ; the map (guest IP -> physical, sorted, 4 bytes each): in its own
                                    ; block, put in the window while it is searched
CURCFG      equ     VARS + #68      ; (2) CPC: the window's configuration now (port, value)
CURPG       equ     VARS + #6A      ; Next: the window's page now
LSEGP       equ     VARS + #6B      ; the last access's segment (SEGP), 0: none
CODELO      equ     VARS + #6E      ; (2) (the SMC build) the program's code: its first offset
CODELEN     equ     VARS + #70      ; (2) and its length
SMCN        equ     VARS + #72      ; the bytes left to look at
SMCO        equ     VARS + #73      ; (2) the offset
SMCV        equ     VARS + #75      ; the byte written there
SMCP        equ     VARS + #76      ; (2) its word in the image
SMCK        equ     VARS + #78      ; its kind
SMCIY       equ     VARS + #79      ; (2) the write's return
HTAB        equ     #DB10           ; the window's opcodes' handlers (2 bytes each, from &40)
LA          equ     VARS + #6C      ; (2) the offset at the window's start for it (the window holds
                                    ; offsets LA to LA + the window's size - 1 of that segment)
IOSTK       equ     #DC00           ; page &DB: io's stack (down from here) and its variables
NCOL        equ     #DB00
NROW        equ     #DB01
FONT        equ     #D800           ; (Next) &D800-&DAFF: the font (D8-DF, the 8087's ESC, have no stubs)
RM16T       equ     #DC00           ; ModR/M -> its r/m's 16-bit register's place (low byte)
REG16T      equ     #DD00           ; ModR/M -> its reg's 16-bit register's place
RM8T        equ     #DE00           ; ... 8-bit
REG8T       equ     #DF00

            ifdef   CPC
WINSZH      equ     #40             ; the window: 16K
WINMASK     equ     #3F
MAPCFG      equ     #7FD5           ; the map's block: expansion bank 2's second
COLS        equ     40              ; the screen: mode 1, 40 x 25 at &4000
ROWS        equ     25
            endif
            ifdef   NEXT
WINSZH      equ     #20             ; the window: 8K
WINMASK     equ     #1F
CODEP       equ     32              ; the code: 8K pages 32-39 in slots 0-7
MAPPG       equ     49              ; the map's page
COLS        equ     32              ; the screen: the ULA, 32 x 24
ROWS        equ     24
            endif

; ---- the variables' page: its fixed part ----
            org     R8TAB
            db      #00, #02, #04, #06, #01, #03, #05, #07

; ---- macros ----
; the linear address of offset HL in SEGP's segment, as the window's address (HL) and its block:
; CPC: BC = the gate array port and value; Next: E = the 8K page
            macro   LIN
            ld      a, (SEGP)
            ld      e, a
            ld      d, high VARS
            ld      a, (de)
            add     a, l
            ld      l, a
            inc     e
            ld      a, (de)
            adc     a, h
            ld      h, a
            inc     e
            ld      a, (de)
            adc     a, 0
            and     #0F
            ifdef   CPC
            add     a, a
            add     a, a
            ld      e, a
            ld      a, h
            rlca
            rlca
            and     3
            or      e
            add     a, a
            add     a, low BLKTAB
            ld      e, a
            ld      a, (de)
            ld      b, a
            inc     e
            ld      a, (de)
            ld      c, a
            ld      a, h
            and     #3F
            or      #40
            ld      h, a
            else
            add     a, a
            add     a, a
            add     a, a
            ld      e, a
            ld      a, h
            rlca
            rlca
            rlca
            and     7
            or      e
            add     a, low BLKTAB
            ld      e, a
            ld      a, (de)
            ld      e, a
            ld      a, h
            and     #1F
            or      #40
            ld      h, a
            endif
            endm

; the window on the block LIN found, unless it is there already (CPC: BC; Next: E)
            macro   WIN
            ifdef   CPC
            ld      de, (CURCFG)
            ld      a, e
            xor     c
            ld      e, a
            ld      a, d
            xor     b
            or      e
            jr      z, $ + 8
            ld      (CURCFG), bc
            out     (c), c
            else
            ld      a, (CURPG)
            cp      e
            jr      z, $ + 16
            ld      a, e
            ld      (CURPG), a
            ld      bc, #243B
            ld      a, #52
            out     (c), a
            inc     b
            out     (c), e
            endif
            endm

; after LIN and WIN: remember the segment and LA (TOFF: the offset) for the next access to hit
; without them; HL (the window address) kept
            macro   SETLA
            ld      a, h
            and     WINMASK
            ld      d, a
            ld      e, l
            ld      b, h
            ld      c, l
            ld      hl, (TOFF)
            or      a
            sbc     hl, de
            ld      (LA), hl
            ld      a, (SEGP)
            ld      (LSEGP), a
            ld      h, b
            ld      l, c
            endm

; (the SMC build: a write to the program's code also changes the image - see smc_chk)
            macro   SMC8
            ifdef   SMC
            ld      a, 1
            jp      smc_chk
            endif
            endm
            macro   SMC16
            ifdef   SMC
            ld      a, 2
            jp      smc_chk
            endif
            endm

; SEGP = the override's segment, else DS (the override used up)
            macro   SEG_DS
            ld      a, (OVR)
            or      a
            jr      nz, $ + 4
            ld      a, low B_DS
            ld      (SEGP), a
            xor     a
            ld      (OVR), a
            endm

; the reg field of MRM: HL = its 16-bit register's place
            macro   GREG16
            ld      a, (MRM)
            rrca
            rrca
            and     #0E
            ld      l, a
            ld      h, high VARS
            endm
; HL = its 8-bit register's place
            macro   GREG8
            ld      a, (MRM)
            rrca
            rrca
            rrca
            and     7
            add     a, low R8TAB
            ld      l, a
            ld      h, high VARS
            ld      l, (hl)
            endm

; AF' from H (A': the result for parity) and L (F')
            macro   SETF
            ld      (SPSAVE), sp
            ld      sp, TMPTOP
            push    hl
            pop     af
            ld      sp, (SPSAVE)
            ex      af, af'
            endm
; H = A', L = F' (AF' kept)
            macro   GETF
            ex      af, af'
            ld      (SPSAVE), sp
            ld      sp, TMPTOP
            push    af
            pop     hl
            ld      sp, (SPSAVE)
            ex      af, af'
            endm

;@block start
; ---- the start: the registers as DOS leaves them for a .COM, then into the image ----
start:
            di
            ld      sp, TMPTOP
            ld      hl, R_AX
            ld      b, 16
st_z:
            ld      (hl), 0
            inc     l
            djnz    st_z
            ld      hl, #FFFE
            ld      (R_SP), hl
            ld      de, (COMSEG)
            xor     a
            ld      iy, st_1
            jp      setseg
st_1:
            ld      de, (COMSEG)
            ld      a, 1
            ld      iy, st_2
            jp      setseg
st_2:
            ld      de, (COMSEG)
            ld      a, 2
            ld      iy, st_3
            jp      setseg
st_3:
            ld      de, (COMSEG)
            ld      a, 3
            ld      iy, st_4
            jp      setseg
st_4:
            xor     a
            ld      (OVR), a
            ld      (REPF), a
            ld      (DFL), a
            ld      hl, SHADOW
            ld      (SHP), hl
            ifdef   CPC
            ld      bc, #7FC0       ; (the window: the screen till the first access)
            ld      (CURCFG), bc
            out     (c), c
            else
            ld      a, CODEP + 2
            ld      (CURPG), a
            endif
            ld      hl, #0002       ; (the flags: none set; A' 0)
            ld      l, 0
            ld      h, 1            ; (A' odd: PF 0)
            SETF
            ld      hl, (ENTRY)
            ld      sp, hl
            ret                     ; into the image

; a segment register A (0 ES, 1 CS, 2 SS, 3 DS) = DE, its base = DE x 16; via IY
setseg:
            ld      l, a
            xor     a
            ld      (LSEGP), a      ; (the last access's window: forgotten)
            ld      a, l
            add     a, a
            ld      l, a
            add     a, a
            add     a, low B_ES
            ld      c, a            ; its base's place
            ld      a, l
            add     a, low S_ES
            ld      l, a
            ld      h, high VARS
            ld      (hl), e
            inc     l
            ld      (hl), d
            ld      l, c
            ld      a, e
            add     a, a
            add     a, a
            add     a, a
            add     a, a
            ld      (hl), a         ; bits 0-7: seg << 4
            inc     l
            ld      a, e
            rrca
            rrca
            rrca
            rrca
            and     #0F
            ld      b, a
            ld      a, d
            add     a, a
            add     a, a
            add     a, a
            add     a, a
            or      b
            ld      (hl), a         ; bits 8-15
            inc     l
            ld      a, d
            rrca
            rrca
            rrca
            rrca
            and     #0F
            ld      (hl), a         ; bits 16-19
            jp      (iy)

;@block mem1
; ---- the data aperture: an access in the same segment and block as the last is a hit (HL - LA
; in the window's size: the window address); else the linear address, the block, the window ----
; rd8: A = the byte at offset HL in SEGP's segment; via IY
rd8:
            ld      a, (SEGP)
            ld      e, a
            ld      a, (LSEGP)
            cp      e
            jr      nz, rd8m
            ld      de, (LA)
            or      a
            sbc     hl, de
            jr      c, rd8b
            ld      a, h
            cp      WINSZH
            jr      nc, rd8b
            set     6, h
            ld      a, (hl)
            jp      (iy)
rd8b:
            add     hl, de
rd8m:
            ld      (TOFF), hl
            LIN
            WIN
            SETLA
            ld      a, (hl)
            jp      (iy)

;@block mem1w
; wr8: the byte (WVAL) to offset HL; via IY
wr8:
            ld      (TOFF), hl
            ld      a, (SEGP)
            ld      e, a
            ld      a, (LSEGP)
            cp      e
            jr      nz, wr8m
            ld      de, (LA)
            or      a
            sbc     hl, de
            jr      c, wr8m
            ld      a, h
            cp      WINSZH
            jr      nc, wr8m
            set     6, h
            jr      wr8w
wr8m:
            ld      hl, (TOFF)
            LIN
            WIN
            SETLA
wr8w:
            ld      a, (WVAL)
            ld      (hl), a
            SMC8
            jp      (iy)

;@block mem2
; rd16: DE = the word at offset HL; via IY
rd16:
            ld      (TOFF), hl
            ld      a, (SEGP)
            ld      e, a
            ld      a, (LSEGP)
            cp      e
            jr      nz, rd16m
            ld      de, (LA)
            or      a
            sbc     hl, de
            jr      c, rd16m
            ld      a, h
            cp      WINSZH
            jr      nc, rd16m
            ld      a, l
            inc     a
            jr      z, rd16m
            set     6, h
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            jp      (iy)
rd16m:
            ld      hl, (TOFF)
            LIN
            ld      a, l
            inc     a
            jp      z, rd16s        ; (its two bytes may be in two blocks)
            WIN
            SETLA
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            jp      (iy)

;@block mem2s
rd16s:
            ld      (T3), iy
            ld      hl, (TOFF)
            ld      iy, rd16b
            jp      rd8
rd16b:
            ld      (T2), a
            ld      hl, (TOFF)
            inc     hl
            ld      iy, rd16c
            jp      rd8
rd16c:
            ld      d, a
            ld      a, (T2)
            ld      e, a
            ld      iy, (T3)
            jp      (iy)

;@block mem3
; wr16: the word (WVAL) to offset HL; via IY
wr16:
            ld      (TOFF), hl
            ld      a, (SEGP)
            ld      e, a
            ld      a, (LSEGP)
            cp      e
            jr      nz, wr16m
            ld      de, (LA)
            or      a
            sbc     hl, de
            jr      c, wr16m
            ld      a, h
            cp      WINSZH
            jr      nc, wr16m
            ld      a, l
            inc     a
            jr      z, wr16m
            set     6, h
            jr      wr16w
wr16m:
            ld      hl, (TOFF)
            LIN
            ld      a, l
            inc     a
            jp      z, wr16s
            WIN
            SETLA
wr16w:
            ld      de, (WVAL)
            ld      (hl), e
            inc     l
            ld      (hl), d
            SMC16
            jp      (iy)
;@block mem3s
wr16s:
            ld      (T3), iy
            ld      hl, (TOFF)
            ld      iy, wr16b
            jp      wr8             ; (the low byte)
wr16b:
            ld      a, (WVAL + 1)
            ld      (WVAL), a
            ld      hl, (TOFF)
            inc     hl
            ld      iy, (T3)
            jp      wr8             ; (the high byte; WVAL left changed)

; push the word HL onto the guest's stack; via IY
push16:
            ld      (WVAL), hl
            ld      hl, (R_SP)
            dec     hl
            dec     hl
            ld      (R_SP), hl
            ld      a, low B_SS
            ld      (SEGP), a
            jp      wr16
; pop a word off the guest's stack into DE; via IY
pop16:
            ld      hl, (R_SP)
            ld      a, l
            ld      (T1), a
            inc     hl
            inc     hl
            ld      (R_SP), hl
            dec     hl
            dec     hl
            ld      a, low B_SS
            ld      (SEGP), a
            jp      rd16

;@block ea
; ---- the operand a ModR/M byte (A) names: carry set - a register, HL its place; carry clear -
; memory, HL its offset, SEGP its segment. Its displacement is taken from the image. Via IX ----
ea16:
            ld      c, a
            cp      #C0
            jr      c, ea_m
            and     7
            add     a, a
            ld      l, a
            ld      h, high VARS
            scf
            jp      (ix)
ea8:
            ld      c, a
            cp      #C0
            jr      c, ea_m
            and     7
            add     a, low R8TAB
            ld      l, a
            ld      h, high VARS
            ld      l, (hl)
            scf
            jp      (ix)
ea_m:
            and     7
            jr      z, ea_0
            dec     a
            jr      z, ea_1
            dec     a
            jr      z, ea_2
            dec     a
            jr      z, ea_3
            dec     a
            jr      z, ea_4
            dec     a
            jr      z, ea_5
            dec     a
            jr      z, ea_6
            ld      hl, (R_BX)      ; 7: [BX]
            ld      b, low B_DS
            jr      ea_d
ea_0:
            ld      hl, (R_BX)
            ld      de, (R_SI)
            add     hl, de
            ld      b, low B_DS
            jr      ea_d
ea_1:
            ld      hl, (R_BX)
            ld      de, (R_DI)
            add     hl, de
            ld      b, low B_DS
            jr      ea_d
ea_2:
            ld      hl, (R_BP)
            ld      de, (R_SI)
            add     hl, de
            ld      b, low B_SS
            jr      ea_d
ea_3:
            ld      hl, (R_BP)
            ld      de, (R_DI)
            add     hl, de
            ld      b, low B_SS
            jr      ea_d
ea_4:
            ld      hl, (R_SI)
            ld      b, low B_DS
            jr      ea_d
ea_5:
            ld      hl, (R_DI)
            ld      b, low B_DS
            jr      ea_d
ea_6:
            ld      a, c
            and     #C0
            jr      nz, ea_bp
            pop     de              ; [disp16]
            ld      a, d
            pop     de
            ld      e, a
            ex      de, hl
            ld      b, low B_DS
            jr      ea_seg
ea_bp:
            ld      hl, (R_BP)
            ld      b, low B_SS
ea_d:
            ld      a, c
            and     #C0
            jr      z, ea_seg
            cp      #40
            jr      z, ea_d8
            pop     de              ; disp16
            ld      a, d
            pop     de
            ld      e, a
            add     hl, de
            jr      ea_seg
ea_d8:
            pop     de
            ld      e, d
            ld      a, d
            rla
            sbc     a, a
            ld      d, a
            add     hl, de
ea_seg:
            ld      a, (OVR)
            or      a
            jr      z, ea_def
            ld      b, a
            xor     a
            ld      (OVR), a
ea_def:
            ld      a, b
            ld      (SEGP), a
            or      a               ; (carry clear: memory)
            jp      (ix)

;@block cores8
; ---- the ALU: D op E -> C, flags into AF'; back via IX (CMP and TEST: nothing to put, straight
; on to the next instruction) ----
c8_add:
            ld      a, d
            add     a, e
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_or:
            ld      a, d
            or      e
            add     a, 0            ; (OF 0, CF 0)
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_adc:
            ex      af, af'
            ld      a, d
            adc     a, e
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_sbb:
            ex      af, af'
            ld      a, d
            sbc     a, e
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_and:
            ld      a, d
            and     e
            add     a, 0
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_sub:
            ld      a, d
            sub     e
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_xor:
            ld      a, d
            xor     e
            add     a, 0
            ld      c, a
            ex      af, af'
            jp      (ix)
c8_cmp:
            ld      a, d
            sub     e
            ex      af, af'
            ret
c8_test:
            ld      a, d
            and     e
            add     a, 0
            ex      af, af'
            ret
cores8:     dw      c8_add, c8_or, c8_adc, c8_sbb, c8_and, c8_sub, c8_xor, c8_cmp

;@block cores16
; HL op DE -> HL, flags into AF'; via IX
c16_add:
            or      a
            adc     hl, de
            ld      a, l
            ex      af, af'
            jp      (ix)
c16_adc:
            ex      af, af'
            adc     hl, de
            ld      a, l
            ex      af, af'
            jp      (ix)
c16_sbb:
            ex      af, af'
            sbc     hl, de
            ld      a, l
            ex      af, af'
            jp      (ix)
c16_sub:
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
            jp      (ix)
c16_cmp:
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
            ret
c16_or:
            ld      a, h
            or      d
            ld      h, a
            ld      a, l
            or      e
            ld      l, a
            jr      c16_lf
c16_and:
            ld      a, h
            and     d
            ld      h, a
            ld      a, l
            and     e
            ld      l, a
            jr      c16_lf
c16_xor:
            ld      a, h
            xor     d
            ld      h, a
            ld      a, l
            xor     e
            ld      l, a
c16_lf:                             ; (a logic op's flags: SF ZF PF, CF 0, OF 0)
            ld      de, 0
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
            jp      (ix)
c16_test:
            ld      a, h
            and     d
            ld      h, a
            ld      a, l
            and     e
            ld      l, a
            ld      de, 0
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
            ret
cores16:    dw      c16_add, c16_or, c16_adc, c16_sbb, c16_and, c16_sub, c16_xor, c16_cmp

;@block f_e8
; ---- ALU forms. HL = the core (patched into the form's JP) ----
; Eb, Gb
f_e8:
            ld      (fe8c + 1), hl
            pop     af
            cp      #C0
            jr      c, fe8_s
            ld      l, a
            ld      h, high RM8T
            ld      c, (hl)
            inc     h
            ld      l, (hl)
            ld      h, high VARS
            ld      e, (hl)         ; E = reg
            ld      l, c
            ld      d, (hl)         ; D = r/m
            ld      (EAOFF), hl
            ld      ix, fe8_rw
            jp      fe8c
fe8_s:
            ld      (MRM), a
            ld      ix, fe8_1
            jp      ea8
fe8_1:
            jr      c, fe8_r
            ld      (EAOFF), hl
            ld      iy, fe8_2
            jp      rd8
fe8_2:
            ld      d, a
            GREG8
            ld      e, (hl)
            ld      ix, fe8_w
            jr      fe8c
fe8_r:
            ld      (EAOFF), hl
            ld      d, (hl)
            GREG8
            ld      e, (hl)
            ld      ix, fe8_rw
fe8c:
            jp      0
fe8_w:
            ld      a, c
            ld      (WVAL), a
            ld      hl, (EAOFF)
            ld      iy, nexti
            jp      wr8
fe8_rw:
            ld      hl, (EAOFF)
            ld      (hl), c
nexti:
            ret

;@block f_ev
; Ev, Gv
f_ev:
            ld      (fevc + 1), hl
            pop     af
            cp      #C0
            jr      c, fev_s
            ld      l, a            ; (registers both: by the tables)
            ld      h, high RM16T
            ld      c, (hl)
            inc     h
            ld      l, (hl)
            ld      h, high VARS
            ld      e, (hl)
            inc     l
            ld      d, (hl)         ; DE = reg
            ld      l, c
            ld      a, c
            ld      (fevx + 1), a
            ld      a, (hl)
            inc     l
            ld      h, (hl)
            ld      l, a            ; HL = r/m
            ld      ix, fevx
            jp      fevc
fevx:
            ld      (VARS), hl      ; (its low byte: the r/m register's)
            ret
fev_s:
            ld      (MRM), a
            ld      ix, fev_1
            jp      ea16
fev_1:
            jr      c, fev_r
            ld      (EAOFF), hl
            ld      iy, fev_2
            jp      rd16
fev_2:
            jp      fev_m
fev_r:
            ld      (EAOFF), hl
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ex      de, hl
            ld      (T1), hl
            GREG16
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      hl, (T1)
            ld      ix, fev_rw
fevc:
            jp      0
fev_rw:
            ld      (T1), hl
            ex      de, hl
            ld      hl, (EAOFF)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret

;@block f_evm
fev_m:                              ; (Ev in memory: DE = its value)
            ld      (T1), de
            GREG16
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      hl, (T1)
            ld      ix, fev_w
            jp      fevc
fev_w:
            ld      (WVAL), hl
            ld      hl, (EAOFF)
            ld      iy, nexti
            jp      wr16

;@block f_g8
; Gb, Eb
f_g8:
            ld      (fg8c + 1), hl
            pop     af
            cp      #C0
            jr      c, fg8_s
            ld      l, a
            ld      h, high RM8T
            ld      c, (hl)
            inc     h
            ld      l, (hl)
            ld      h, high VARS
            ld      d, (hl)         ; D = reg
            ld      (EAOFF), hl
            ld      l, c
            ld      e, (hl)         ; E = r/m
            ld      ix, fg8_w
            jp      fg8c
fg8_s:
            ld      (MRM), a
            ld      ix, fg8_1
            jp      ea8
fg8_1:
            jr      c, fg8_r
            ld      iy, fg8_2
            jp      rd8
fg8_r:
            ld      a, (hl)
fg8_2:
            ld      e, a
            GREG8
            ld      (EAOFF), hl
            ld      d, (hl)
            ld      ix, fg8_w
fg8c:
            jp      0
fg8_w:
            ld      hl, (EAOFF)
            ld      (hl), c
            ret

;@block f_gv
; Gv, Ev
f_gv:
            ld      (fgvc + 1), hl
            pop     af
            cp      #C0
            jr      c, fgv_s
            ld      l, a
            ld      h, high RM16T
            ld      c, (hl)
            inc     h
            ld      l, (hl)
            ld      a, l
            ld      (fgvx + 1), a
            ld      h, high VARS
            ld      a, (hl)
            inc     l
            ld      h, (hl)
            ld      l, a            ; HL = reg
            ld      a, c
            ld      c, l
            ld      b, h
            ld      l, a
            ld      h, high VARS
            ld      e, (hl)
            inc     l
            ld      d, (hl)         ; DE = r/m
            ld      l, c
            ld      h, b
            ld      ix, fgvx
            jp      fgvc
fgvx:
            ld      (VARS), hl
            ret
fgv_s:
            ld      (MRM), a
            ld      ix, fgv_1
            jp      ea16
fgv_1:
            jr      c, fgv_r
            ld      iy, fgv_2
            jp      rd16
fgv_r:
            ld      e, (hl)
            inc     l
            ld      d, (hl)
fgv_2:
            GREG16
            ld      (EAOFF), hl
            ld      a, (hl)
            inc     l
            ld      h, (hl)
            ld      l, a
            ld      ix, fgv_w
fgvc:
            jp      0
fgv_w:
            ex      de, hl
            ld      hl, (EAOFF)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret

;@block f_acc
; AL, Ib
f_al:
            ld      (falc + 1), hl
            pop     de
            ld      e, d
            ld      a, (R_AX)
            ld      d, a
            ld      ix, fal_w
falc:
            jp      0
fal_w:
            ld      a, c
            ld      (R_AX), a
            ret
; AX, Iv
f_ax:
            ld      (faxc + 1), hl
            pop     de
            pop     hl
            ld      e, d
            ld      d, h
            ld      hl, (R_AX)
            ld      ix, fax_w
faxc:
            jp      0
fax_w:
            ld      (R_AX), hl
            ret

;@block alu_ops
; the ALU rows' entries
h_e8_0:
            ld      hl, (cores8 + 0)
            jp      f_e8
h_ev_0:
            ld      hl, (cores16 + 0)
            jp      f_ev
h_g8_0:
            ld      hl, (cores8 + 0)
            jp      f_g8
h_gv_0:
            ld      hl, (cores16 + 0)
            jp      f_gv
h_al_0:
            ld      hl, (cores8 + 0)
            jp      f_al
h_ax_0:
            ld      hl, (cores16 + 0)
            jp      f_ax
h_e8_1:
            ld      hl, (cores8 + 2)
            jp      f_e8
h_ev_1:
            ld      hl, (cores16 + 2)
            jp      f_ev
h_g8_1:
            ld      hl, (cores8 + 2)
            jp      f_g8
h_gv_1:
            ld      hl, (cores16 + 2)
            jp      f_gv
h_al_1:
            ld      hl, (cores8 + 2)
            jp      f_al
h_ax_1:
            ld      hl, (cores16 + 2)
            jp      f_ax
h_e8_2:
            ld      hl, (cores8 + 4)
            jp      f_e8
h_ev_2:
            ld      hl, (cores16 + 4)
            jp      f_ev
h_g8_2:
            ld      hl, (cores8 + 4)
            jp      f_g8
h_gv_2:
            ld      hl, (cores16 + 4)
            jp      f_gv
h_al_2:
            ld      hl, (cores8 + 4)
            jp      f_al
h_ax_2:
            ld      hl, (cores16 + 4)
            jp      f_ax
h_e8_3:
            ld      hl, (cores8 + 6)
            jp      f_e8
h_ev_3:
            ld      hl, (cores16 + 6)
            jp      f_ev
h_g8_3:
            ld      hl, (cores8 + 6)
            jp      f_g8
h_gv_3:
            ld      hl, (cores16 + 6)
            jp      f_gv
h_al_3:
            ld      hl, (cores8 + 6)
            jp      f_al
h_ax_3:
            ld      hl, (cores16 + 6)
            jp      f_ax
;@block alu_ops2
h_e8_4:
            ld      hl, (cores8 + 8)
            jp      f_e8
h_ev_4:
            ld      hl, (cores16 + 8)
            jp      f_ev
h_g8_4:
            ld      hl, (cores8 + 8)
            jp      f_g8
h_gv_4:
            ld      hl, (cores16 + 8)
            jp      f_gv
h_al_4:
            ld      hl, (cores8 + 8)
            jp      f_al
h_ax_4:
            ld      hl, (cores16 + 8)
            jp      f_ax
h_e8_5:
            ld      hl, (cores8 + 10)
            jp      f_e8
h_ev_5:
            ld      hl, (cores16 + 10)
            jp      f_ev
h_g8_5:
            ld      hl, (cores8 + 10)
            jp      f_g8
h_gv_5:
            ld      hl, (cores16 + 10)
            jp      f_gv
h_al_5:
            ld      hl, (cores8 + 10)
            jp      f_al
h_ax_5:
            ld      hl, (cores16 + 10)
            jp      f_ax
h_e8_6:
            ld      hl, (cores8 + 12)
            jp      f_e8
h_ev_6:
            ld      hl, (cores16 + 12)
            jp      f_ev
h_g8_6:
            ld      hl, (cores8 + 12)
            jp      f_g8
h_gv_6:
            ld      hl, (cores16 + 12)
            jp      f_gv
h_al_6:
            ld      hl, (cores8 + 12)
            jp      f_al
h_ax_6:
            ld      hl, (cores16 + 12)
            jp      f_ax
h_e8_7:
            ld      hl, (cores8 + 14)
            jp      f_e8
h_ev_7:
            ld      hl, (cores16 + 14)
            jp      f_ev
h_g8_7:
            ld      hl, (cores8 + 14)
            jp      f_g8
h_gv_7:
            ld      hl, (cores16 + 14)
            jp      f_gv
h_al_7:
            ld      hl, (cores8 + 14)
            jp      f_al
h_ax_7:
            ld      hl, (cores16 + 14)
            jp      f_ax

;@block grp1
; ---- 80/82 Eb,Ib  81 Ev,Iv  83 Ev,Ib (sign extended): the op from the reg field ----
h_80:
            pop     af
            ld      (MRM), a
            rrca
            rrca
            and     #0E
            add     a, low cores8
            ld      l, a
            ld      h, high cores8
            ld      a, (hl)
            inc     hl
            ld      h, (hl)
            ld      l, a
            ld      (g80c + 1), hl
            ld      a, (MRM)
            ld      ix, g80_1
            jp      ea8
g80_1:
            jr      c, g80_r
            ld      (EAOFF), hl
            ld      iy, g80_2
            jp      rd8
g80_2:
            ld      c, a
            pop     de
            ld      e, d
            ld      d, c
            ld      ix, fe8_w
            jr      g80c
g80_r:
            ld      (EAOFF), hl
            ld      c, (hl)
            pop     de
            ld      e, d
            ld      d, c
            ld      ix, fe8_rw
g80c:
            jp      0

;@block grp1w
h_81:
            ld      a, 0
            jr      g81
h_83:
            ld      a, 1
g81:
            ld      (T2), a
            pop     af
            ld      (MRM), a
            ld      c, a
            rrca
            rrca
            and     #0E
            add     a, low cores16
            ld      l, a
            ld      h, high cores16
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      (g81c + 1), de
            ld      a, c
            cp      #C0
            jr      c, g81_m
            ld      l, a            ; (a register: by the table)
            ld      h, high RM16T
            ld      l, (hl)
            ld      h, high VARS
            ld      (EAOFF), hl
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      ix, fev_rw
            jr      g81_i
g81_m:
            ld      ix, g81_1
            jp      ea16
g81_1:
            jr      c, g81_r
            ld      (EAOFF), hl
            ld      iy, g81_2
            jp      rd16
g81_2:
            ld      ix, fev_w
            jr      g81_i
g81_r:
            ld      (EAOFF), hl
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      ix, fev_rw
g81_i:                              ; DE = the operand: HL = it, DE = the immediate
            ex      de, hl
            ld      a, (T2)
            or      a
            jr      nz, g81_s
            pop     de
            ld      a, d
            pop     de
            ld      e, a
            jr      g81c
g81_s:
            pop     de
            ld      e, d
            ld      a, d
            rla
            sbc     a, a
            ld      d, a
g81c:
            jp      0

;@block mov1
; ---- MOV ----
h_89:                               ; Ev, Gv
            pop     af
            cp      #C0
            jr      c, h_89s
            ld      l, a
            ld      h, high RM16T
            ld      e, (hl)
            inc     h
            ld      l, (hl)
            ld      h, high VARS
            ld      d, h
            ldi
            ldi
            ret
h_89s:
            ld      (MRM), a
            ld      ix, m89_1
            jp      ea16
m89_1:
            jr      c, m89_r
            ld      (T1), hl
            GREG16
            ld      a, (hl)
            inc     l
            ld      h, (hl)
            ld      l, a
            ld      (WVAL), hl
            ld      hl, (T1)
            ld      iy, nexti
            jp      wr16
m89_r:
            ex      de, hl
            GREG16
            ldi
            ldi
            ret
h_8a:                               ; Gb, Eb
            pop     af
            cp      #C0
            jr      c, h_8as
            ld      l, a
            ld      h, high REG8T
            ld      e, (hl)
            dec     h
            ld      l, (hl)
            ld      h, high VARS
            ld      d, h
            ld      a, (hl)
            ld      (de), a
            ret
h_8as:
            ld      (MRM), a
            ld      ix, m8a_1
            jp      ea8
m8a_1:
            jr      c, m8a_r
            ld      iy, m8a_2
            jp      rd8
m8a_r:
            ld      a, (hl)
m8a_2:
            ld      c, a
            GREG8
            ld      (hl), c
            ret
h_8b:                               ; Gv, Ev
            pop     af
            cp      #C0
            jr      c, h_8bs
            ld      l, a
            ld      h, high REG16T
            ld      e, (hl)
            dec     h
            ld      l, (hl)
            ld      h, high VARS
            ld      d, h
            ldi
            ldi
            ret
h_8bs:
            ld      (MRM), a
            ld      ix, m8b_1
            jp      ea16
m8b_1:
            jr      c, m8b_r
            ld      iy, m8b_2
            jp      rd16
m8b_r:
            ld      e, (hl)
            inc     l
            ld      d, (hl)
m8b_2:
            GREG16
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret

;@block mov2
h_88:                               ; Eb, Gb
            pop     af
            cp      #C0
            jr      c, h_88s
            ld      l, a
            ld      h, high RM8T
            ld      e, (hl)
            inc     h
            ld      l, (hl)
            ld      h, high VARS
            ld      d, h
            ld      a, (hl)
            ld      (de), a
            ret
h_88s:
            ld      (MRM), a
            ld      ix, m88b_1
            jp      ea8
m88b_1:
            jr      c, m88b_r
            ld      (T1), hl
            GREG8
            ld      a, (hl)
            ld      (WVAL), a
            ld      hl, (T1)
            ld      iy, nexti
            jp      wr8
m88b_r:
            ex      de, hl
            GREG8
            ld      a, (hl)
            ld      (de), a
            ret
h_c6:                               ; Eb, Ib
            pop     af
            ld      ix, mc6_1
            jp      ea8
mc6_1:
            pop     de
            jr      c, mc6_r
            ld      a, d
            ld      (WVAL), a
            ld      iy, nexti
            jp      wr8
mc6_r:
            ld      (hl), d
            ret
h_c7:                               ; Ev, Iv
            pop     af
            ld      ix, mc7_1
            jp      ea16
mc7_1:
            pop     de
            ld      a, d
            pop     de
            ld      e, a
            jr      c, mc7_r
            ld      (WVAL), de
            ld      iy, nexti
            jp      wr16
mc7_r:
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret
h_8d:                               ; LEA Gv, M
            pop     af
            ld      (MRM), a
            ld      ix, m8d_1
            jp      ea16
m8d_1:
            ex      de, hl
            GREG16
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret

;@block mov3
h_8c:                               ; Ev, Sw
            pop     af
            ld      (MRM), a
            ld      ix, m8c_1
            jp      ea16
m8c_1:
            ld      b, 0
            rl      b               ; (B 1: a register)
            ld      (T1), hl
            ld      a, (MRM)
            rrca
            rrca
            and     #06
            add     a, low S_ES
            ld      l, a
            ld      h, high VARS
            ld      e, (hl)
            inc     l
            ld      d, (hl)         ; DE = the segment register
            ld      hl, (T1)
            ld      a, b
            or      a
            jr      nz, m8c_r
            ld      (WVAL), de
            ld      iy, nexti
            jp      wr16
m8c_r:
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret
h_8e:                               ; Sw, Ev
            pop     af
            ld      (MRM), a
            ld      ix, m8e_1
            jp      ea16
m8e_1:
            jr      c, m8e_r
            ld      iy, m8e_2
            jp      rd16
m8e_r:
            ld      e, (hl)
            inc     l
            ld      d, (hl)
m8e_2:
            ld      a, (MRM)
            rrca
            rrca
            rrca
            and     3
            ld      iy, nexti
            jp      setseg
h_a0:                               ; AL, [moffs]
            pop     de
            ld      a, d
            pop     de
            ld      l, a
            ld      h, d
            SEG_DS
            ld      iy, ma0_1
            jp      rd8
ma0_1:
            ld      (R_AX), a
            ret
h_a1:                               ; AX, [moffs]
            pop     de
            ld      a, d
            pop     de
            ld      l, a
            ld      h, d
            SEG_DS
            ld      iy, ma1_1
            jp      rd16
ma1_1:
            ld      (R_AX), de
            ret
h_a2:                               ; [moffs], AL
            pop     de
            ld      a, d
            pop     de
            ld      l, a
            ld      h, d
            SEG_DS
            ld      a, (R_AX)
            ld      (WVAL), a
            ld      iy, nexti
            jp      wr8
h_a3:                               ; [moffs], AX
            pop     de
            ld      a, d
            pop     de
            ld      l, a
            ld      h, d
            SEG_DS
            ld      de, (R_AX)
            ld      (WVAL), de
            ld      iy, nexti
            jp      wr16

;@block incdec
; ---- INC / DEC r16 (40-4F): HL = the register's place. CF kept ----
f_inc:
            ld      b, 0
            jr      f_id
f_dec:
            ld      b, 1
f_id:
            ld      (EAOFF), hl
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ex      de, hl
            ld      ix, f_id1
            jp      incdec16
f_id1:
            ex      de, hl
            ld      hl, (EAOFF)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret
; HL = HL +- 1 (B 0 / 1), the flags as INC / DEC set them (CF kept); via IX
incdec16:
            ld      de, 1
            ex      af, af'
            jr      c, idc_1
            or      a
            ld      a, b
            or      a
            jr      nz, idc_d0
            adc     hl, de
            jr      idc_0
idc_d0:
            sbc     hl, de
idc_0:
            ld      a, l
            scf
            ccf
            ex      af, af'
            jp      (ix)
idc_1:
            or      a
            ld      a, b
            or      a
            jr      nz, idc_d1
            adc     hl, de
            jr      idc_1e
idc_d1:
            sbc     hl, de
idc_1e:
            ld      a, l
            scf
            ex      af, af'
            jp      (ix)
;@block incdec8
; 8-bit: C = C +- 1 (B 0 / 1), CF kept; via IX
incdec8b:
            ld      a, b
            or      a
            jr      nz, i8_dec
            ex      af, af'
            ld      a, c
            inc     a
            ld      c, a
            ex      af, af'
            jp      (ix)
i8_dec:
            ex      af, af'
            ld      a, c
            dec     a
            ld      c, a
            ex      af, af'
            jp      (ix)

;@block r16ops
h_inc_0:
            ld      hl, R_AX
            jp      f_inc
h_dec_0:
            ld      hl, R_AX
            jp      f_dec
h_push_0:
            ld      hl, (R_AX)
            ld      iy, nexti
            jp      push16
h_pop_0:
            ld      hl, R_AX
            jp      f_pop
h_xchg_0:
            ld      hl, R_AX
            jp      f_xchg
h_inc_1:
            ld      hl, R_CX
            jp      f_inc
h_dec_1:
            ld      hl, R_CX
            jp      f_dec
h_push_1:
            ld      hl, (R_CX)
            ld      iy, nexti
            jp      push16
h_pop_1:
            ld      hl, R_CX
            jp      f_pop
h_xchg_1:
            ld      hl, R_CX
            jp      f_xchg
h_inc_2:
            ld      hl, R_DX
            jp      f_inc
h_dec_2:
            ld      hl, R_DX
            jp      f_dec
h_push_2:
            ld      hl, (R_DX)
            ld      iy, nexti
            jp      push16
h_pop_2:
            ld      hl, R_DX
            jp      f_pop
h_xchg_2:
            ld      hl, R_DX
            jp      f_xchg
h_inc_3:
            ld      hl, R_BX
            jp      f_inc
h_dec_3:
            ld      hl, R_BX
            jp      f_dec
h_push_3:
            ld      hl, (R_BX)
            ld      iy, nexti
            jp      push16
h_pop_3:
            ld      hl, R_BX
            jp      f_pop
h_xchg_3:
            ld      hl, R_BX
            jp      f_xchg
;@block r16ops2
h_inc_4:
            ld      hl, R_SP
            jp      f_inc
h_dec_4:
            ld      hl, R_SP
            jp      f_dec
h_push_4:
            ld      hl, (R_SP)
            ld      iy, nexti
            jp      push16
h_pop_4:
            ld      hl, R_SP
            jp      f_pop
h_xchg_4:
            ld      hl, R_SP
            jp      f_xchg
h_inc_5:
            ld      hl, R_BP
            jp      f_inc
h_dec_5:
            ld      hl, R_BP
            jp      f_dec
h_push_5:
            ld      hl, (R_BP)
            ld      iy, nexti
            jp      push16
h_pop_5:
            ld      hl, R_BP
            jp      f_pop
h_xchg_5:
            ld      hl, R_BP
            jp      f_xchg
h_inc_6:
            ld      hl, R_SI
            jp      f_inc
h_dec_6:
            ld      hl, R_SI
            jp      f_dec
h_push_6:
            ld      hl, (R_SI)
            ld      iy, nexti
            jp      push16
h_pop_6:
            ld      hl, R_SI
            jp      f_pop
h_xchg_6:
            ld      hl, R_SI
            jp      f_xchg
h_inc_7:
            ld      hl, R_DI
            jp      f_inc
h_dec_7:
            ld      hl, R_DI
            jp      f_dec
h_push_7:
            ld      hl, (R_DI)
            ld      iy, nexti
            jp      push16
h_pop_7:
            ld      hl, R_DI
            jp      f_pop
h_xchg_7:
            ld      hl, R_DI
            jp      f_xchg
h_push_sp:                          ; (the 8086 pushes SP as it is after the decrement)
            ld      hl, (R_SP)
            dec     hl
            dec     hl
            ld      iy, nexti
            jp      push16

;@block stack1
f_pop:
            ld      (EAOFF), hl
            ld      iy, fpop_1
            jp      pop16
fpop_1:
            ld      hl, (EAOFF)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret
f_xchg:
            ld      de, (R_AX)
            ld      a, (hl)
            ld      (R_AX), a
            ld      (hl), e
            inc     l
            ld      a, (hl)
            ld      (R_AX + 1), a
            ld      (hl), d
            ret
h_push_es:
            ld      hl, (S_ES)
            ld      iy, nexti
            jp      push16
h_push_cs:
            ld      hl, (S_CS)
            ld      iy, nexti
            jp      push16
h_push_ss:
            ld      hl, (S_SS)
            ld      iy, nexti
            jp      push16
h_push_ds:
            ld      hl, (S_DS)
            ld      iy, nexti
            jp      push16
h_pop_es:
            xor     a
            jr      f_popseg
h_pop_ss:
            ld      a, 2
            jr      f_popseg
h_pop_ds:
            ld      a, 3
f_popseg:
            ld      (OLDA), a
            ld      iy, fps_1
            jp      pop16
fps_1:
            ld      a, (OLDA)
            ld      iy, nexti
            jp      setseg
h_nop:
            ret
h_cbw:
            ld      a, (R_AX)
            rla
            sbc     a, a
            ld      (R_AX + 1), a
            ret
h_cwd:
            ld      a, (R_AX + 1)
            rla
            sbc     a, a
            ld      (R_DX), a
            ld      (R_DX + 1), a
            ret
h_goto:                             ; (the image's own: on to the next part of the image)
            pop     hl
            ld      sp, hl
            ret

;@block flagops
; ---- the flags word ----
; DE = the 8086 FLAGS from AF' and DFL
mkflags:
            GETF
            ld      a, l
            and     #D1             ; CF, AF, ZF, SF
            or      #02
            ld      e, a
            ld      a, h
            or      a
            jp      po, mkf_1
            set     2, e            ; PF (the result's parity even)
mkf_1:
            ld      a, l
            and     4               ; OF (P/V) -> bit 11
            add     a, a
            or      #F2             ; IF, bits 12-15 (an 8086's are 1)
            ld      d, a
            ld      a, (DFL)
            or      a
            jr      z, mkf_2
            set     2, d
mkf_2:
            jp      (ix)
; AF' from the 8086 FLAGS in DE (OF from D, the low byte's CF AF ZF SF PF)
setflags:
            ld      a, e
            and     #D1
            ld      l, a
            bit     3, d
            jr      z, sf_1
            set     2, l
sf_1:
            ld      h, 0            ; A' even: PF 1
            bit     2, e
            jr      nz, sf_2
            inc     h               ; odd: PF 0
sf_2:
            SETF
            jp      (ix)
h_pushf:
            ld      ix, hpf_1
            jp      mkflags
hpf_1:
            ex      de, hl
            ld      iy, nexti
            jp      push16
h_popf:
            ld      iy, hpp_1
            jp      pop16
hpp_1:
            ld      a, d
            rrca
            rrca
            and     1
            ld      (DFL), a
            ld      ix, nexti
            jp      setflags
h_lahf:
            ld      ix, hlh_1
            jp      mkflags
hlh_1:
            ld      a, e
            ld      (R_AX + 1), a
            ret
h_sahf:
            ld      ix, hsh_1
            jp      mkflags         ; (D: OF and DF as they are)
hsh_1:
            ld      a, (R_AX + 1)
            ld      e, a
            ld      ix, nexti
            jp      setflags
h_clc:
            ex      af, af'
            scf
            ccf
            ex      af, af'
            ret
h_stc:
            ex      af, af'
            scf
            ex      af, af'
            ret
h_cmc:
            ex      af, af'
            ccf
            ex      af, af'
            ret
h_cld:
            xor     a
            ld      (DFL), a
            ret
h_std:
            ld      a, 1
            ld      (DFL), a
            ret

;@block jcc
; ---- Jcc: the image's operand word is the target's physical address ----
j_take:
            ex      af, af'
            pop     hl
            ld      sp, hl
            ret
j_not:
            ex      af, af'
            pop     hl
            ret
h_jo:
            ex      af, af'
            jp      pe, j_take
            jp      j_not
h_jno:
            ex      af, af'
            jp      po, j_take
            jp      j_not
h_jb:
            ex      af, af'
            jp      c, j_take
            jp      j_not
h_jnb:
            ex      af, af'
            jp      nc, j_take
            jp      j_not
h_jz:
            ex      af, af'
            jp      z, j_take
            jp      j_not
h_jnz:
            ex      af, af'
            jp      nz, j_take
            jp      j_not
h_jbe:
            ex      af, af'
            jp      c, j_take
            jp      z, j_take
            jp      j_not
h_ja:
            ex      af, af'
            jp      c, j_not
            jp      z, j_not
            jp      j_take
h_js:
            ex      af, af'
            jp      m, j_take
            jp      j_not
h_jns:
            ex      af, af'
            jp      p, j_take
            jp      j_not
h_jp:
            ex      af, af'
            ld      b, a
            ex      af, af'
            ld      a, b
            or      a
            jp      pe, j_jmp
            pop     hl
            ret
h_jnp:
            ex      af, af'
            ld      b, a
            ex      af, af'
            ld      a, b
            or      a
            jp      po, j_jmp
            pop     hl
            ret
h_jl:                               ; SF != OF
            ex      af, af'
j_l:
            jp      m, j_l1
            jp      pe, j_take
            jp      j_not
j_l1:
            jp      po, j_take
            jp      j_not
h_jge:                              ; SF == OF
            ex      af, af'
j_ge:
            jp      m, j_ge1
            jp      po, j_take
            jp      j_not
j_ge1:
            jp      pe, j_take
            jp      j_not
h_jle:                              ; ZF or SF != OF
            ex      af, af'
            jp      z, j_take
            jp      j_l
h_jg:                               ; not ZF and SF == OF
            ex      af, af'
            jp      z, j_not
            jp      j_ge
h_jmp:                              ; EB, E9: JMP (the target pre-baked)
j_jmp:
            pop     hl
            ld      sp, hl
            ret

;@block loops
h_loop:
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            ld      a, h
            or      l
            jr      z, lp_not
            pop     hl
            ld      sp, hl
            ret
lp_not:
            pop     hl
            ret
h_loopz:                            ; E1: while CX and ZF
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            ld      a, h
            or      l
            jr      z, lp_not
            ex      af, af'
            jp      z, j_take
            jp      j_not
h_loopnz:                           ; E0: while CX and not ZF
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            ld      a, h
            or      l
            jr      z, lp_not
            ex      af, af'
            jp      nz, j_take
            jp      j_not
h_jcxz:
            ld      hl, (R_CX)
            ld      a, h
            or      l
            jr      nz, lp_not
            pop     hl
            ld      sp, hl
            ret

;@block calls
; ---- CALL rel16 (E8): the image's words: the target (physical), the return (guest IP) ----
h_call:
            pop     hl
            ld      (DVQ), hl
            pop     hl
            ld      (DVS), hl
            ld      iy, hc_1
            jp      push16
hc_1:                               ; the shadow: (guest return, physical return)
            ld      hl, (SHP)
            ld      de, (DVS)
            ld      (hl), e
            inc     l
            ld      (hl), d
            inc     l
            ld      (DVL), sp
            ld      de, (DVL)
            ld      (hl), e
            inc     l
            ld      (hl), d
            inc     l
            ld      (SHP), hl
            ld      hl, (DVQ)
            ld      sp, hl
            ret
h_ret:
            ld      iy, ret_de
            jp      pop16
h_retn:                             ; C2: RET imm16
            pop     de
            ld      a, d
            pop     de
            ld      e, a
            ld      (DVS), de
            ld      iy, hrn_1
            jp      pop16
hrn_1:
            ld      hl, (R_SP)
            ld      bc, (DVS)
            add     hl, bc
            ld      (R_SP), hl
; on to guest IP DE: the shadow's top if it is that, else the map
ret_de:
            ld      hl, (SHP)
            dec     l
            dec     l
            dec     l
            dec     l
            ld      a, (hl)
            cp      e
            jr      nz, ret_m
            inc     l
            ld      a, (hl)
            cp      d
            jr      nz, ret_m
            inc     l
            ld      c, (hl)
            inc     l
            ld      b, (hl)
            ld      a, l
            sub     3
            ld      l, a
            ld      (SHP), hl
            ld      h, b
            ld      l, c
            ld      sp, hl
            ret
ret_m:
            ex      de, hl
            ld      a, h
            or      l
            jp      z, x_exit0      ; (RET to 0: PSP's INT 20h)
            ld      ix, ret_m1
            jp      map_find
ret_m1:
            ld      sp, hl
            ret

;@block mapfind
; HL = the guest IP -> HL = its physical address (the map: sorted, binary search); via IX
map_find:
            ld      (MKEY), hl
            ifdef   CPC
            ld      bc, MAPCFG
            out     (c), c
            else
            ld      bc, #243B
            ld      a, #52
            out     (c), a
            inc     b
            ld      a, MAPPG
            out     (c), a
            endif
            ld      hl, 0
            ld      (MLO), hl
            ld      hl, (MCOUNT)
            ld      (MHI), hl
mf_l:
            ld      hl, (MLO)
            ld      de, (MHI)
            or      a
            sbc     hl, de
            jr      nc, mf_no
            ld      hl, (MLO)
            add     hl, de
            srl     h
            rr      l
            ld      (T1), hl
            add     hl, hl
            add     hl, hl
            ld      de, MAPTAB
            add     hl, de
            ld      e, (hl)
            inc     hl
            ld      d, (hl)
            inc     hl
            ld      (T2), hl
            ld      hl, (MKEY)
            or      a
            sbc     hl, de
            jr      z, mf_yes
            jr      c, mf_lt
            ld      hl, (T1)
            inc     hl
            ld      (MLO), hl
            jr      mf_l
mf_lt:
            ld      hl, (T1)
            ld      (MHI), hl
            jr      mf_l
mf_yes:
            ld      hl, (T2)
            ld      e, (hl)
            inc     hl
            ld      d, (hl)
            ld      (T2), de
            ld      iy, mf_y2
            jp      win_back
mf_y2:
            ld      hl, (T2)
            jp      (ix)
mf_no:
            ld      iy, mf_n2
            jp      win_back
mf_n2:
            ld      hl, (MKEY)
            ld      a, 3
            jp      tr_io
; the window back on its block (CURCFG / CURPG); via IY
win_back:
            ifdef   CPC
            ld      bc, (CURCFG)
            out     (c), c
            else
            ld      bc, #243B
            ld      a, #52
            out     (c), a
            inc     b
            ld      a, (CURPG)
            out     (c), a
            endif
            jp      (iy)

;@block grpff
; ---- FF: /0 INC Ev, /1 DEC Ev, /2 CALL Ev, /4 JMP Ev, /6 PUSH Ev ----
h_ff:
            pop     af
            ld      (MRM), a
            ld      ix, gff_1
            jp      ea16
gff_1:
            jr      c, gff_r
            ld      (EAOFF), hl
            ld      iy, gff_2
            jp      rd16
gff_r:
            ld      (EAOFF), hl
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      a, 1
            jr      gff_3
gff_2:
            xor     a
gff_3:
            ld      (OLDA), a       ; 1: a register
            ex      de, hl          ; HL = the operand
            ld      a, (MRM)
            and     #38
            jr      z, gff_inc
            cp      #08
            jr      z, gff_dec
            cp      #10
            jp      z, gff_call
            cp      #20
            jp      z, gff_jmp
            cp      #30
            jp      z, gff_push
            jp      h_bad
gff_inc:
            ld      b, 0
            jr      gff_id
gff_dec:
            ld      b, 1
gff_id:
            ld      ix, gff_w
            jp      incdec16
gff_w:                              ; HL back to the operand
            ld      a, (OLDA)
            or      a
            jr      z, gff_wm
            ex      de, hl
            ld      hl, (EAOFF)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret
gff_wm:
            ld      (WVAL), hl
            ld      hl, (EAOFF)
            ld      iy, nexti
            jp      wr16
gff_push:
            ld      iy, nexti
            jp      push16

;@block grpff2
gff_jmp:
            ld      ix, gff_j1
            jp      map_find
gff_j1:
            ld      sp, hl
            ret
gff_call:                           ; (the image's extra word: the return, guest IP)
            ld      (DVQ), hl
            pop     hl
            ld      (DVS), hl
            ld      iy, gfc_1
            jp      push16
gfc_1:
            ld      hl, (SHP)
            ld      de, (DVS)
            ld      (hl), e
            inc     l
            ld      (hl), d
            inc     l
            ld      (DVL), sp
            ld      de, (DVL)
            ld      (hl), e
            inc     l
            ld      (hl), d
            inc     l
            ld      (SHP), hl
            ld      hl, (DVQ)
            ld      ix, gff_j1
            jp      map_find
; ---- 8F /0: POP Ev ----
h_8f:
            ld      iy, h8f_1
            jp      pop16
h8f_1:
            ld      (WVAL), de
            pop     af
            ld      ix, h8f_2
            jp      ea16
h8f_2:
            jr      c, h8f_r
            ld      iy, nexti
            jp      wr16
h8f_r:
            ld      de, (WVAL)
            ld      (hl), e
            inc     l
            ld      (hl), d
            ret

;@block grpfe
; ---- FE: /0 INC Eb, /1 DEC Eb ----
h_fe:
            pop     af
            ld      (MRM), a
            ld      ix, gfe_1
            jp      ea8
gfe_1:
            jr      c, gfe_r
            ld      (EAOFF), hl
            ld      iy, gfe_2
            jp      rd8
gfe_2:
            ld      c, a
            ld      ix, fe8_w
            jr      gfe_3
gfe_r:
            ld      (EAOFF), hl
            ld      c, (hl)
            ld      ix, fe8_rw
gfe_3:
            ld      a, (MRM)
            and     #30
            jp      nz, h_bad
            ld      a, (MRM)
            rrca
            rrca
            rrca
            and     1
            ld      b, a
            jp      incdec8b

;@block xchg
; ---- XCHG Eb,Gb / Ev,Gv ; TEST ----
h_86:
            pop     af
            ld      (MRM), a
            ld      ix, x86_1
            jp      ea8
x86_1:
            jr      c, x86_r
            ld      (EAOFF), hl
            ld      iy, x86_2
            jp      rd8
x86_2:
            ld      c, a
            GREG8
            ld      a, (hl)
            ld      (hl), c
            ld      (WVAL), a
            ld      hl, (EAOFF)
            ld      iy, nexti
            jp      wr8
x86_r:
            ex      de, hl
            GREG8
            ld      a, (de)
            ld      c, (hl)
            ld      (hl), a
            ld      a, c
            ld      (de), a
            ret
h_87:
            pop     af
            ld      (MRM), a
            ld      ix, x87_1
            jp      ea16
x87_1:
            jr      c, x87_r
            ld      (EAOFF), hl
            ld      iy, x87_2
            jp      rd16
x87_2:
            GREG16
            ld      a, (hl)
            ld      (hl), e
            ld      e, a
            inc     l
            ld      a, (hl)
            ld      (hl), d
            ld      d, a
            ld      (WVAL), de
            ld      hl, (EAOFF)
            ld      iy, nexti
            jp      wr16
x87_r:
            ex      de, hl
            GREG16
            ld      b, 2
x87_l:
            ld      a, (de)
            ld      c, (hl)
            ld      (hl), a
            ld      a, c
            ld      (de), a
            inc     e
            inc     l
            djnz    x87_l
            ret
h_84:
            ld      hl, c8_test
            jp      f_g8
h_85:
            ld      hl, c16_test
            jp      f_gv
h_a8:
            ld      hl, c8_test
            jp      f_al
h_a9:
            ld      hl, c16_test
            jp      f_ax

;@block movimm
; ---- B0-BF: MOV r, imm ----
h_movb_0:
            pop     de
            ld      a, d
            ld      (R_AX), a
            ret
h_movb_1:
            pop     de
            ld      a, d
            ld      (R_CX), a
            ret
h_movb_2:
            pop     de
            ld      a, d
            ld      (R_DX), a
            ret
h_movb_3:
            pop     de
            ld      a, d
            ld      (R_BX), a
            ret
h_movb_4:
            pop     de
            ld      a, d
            ld      (R_AX + 1), a
            ret
h_movb_5:
            pop     de
            ld      a, d
            ld      (R_CX + 1), a
            ret
h_movb_6:
            pop     de
            ld      a, d
            ld      (R_DX + 1), a
            ret
h_movb_7:
            pop     de
            ld      a, d
            ld      (R_BX + 1), a
            ret
h_movw_0:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_AX), hl
            ret
h_movw_1:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_CX), hl
            ret
h_movw_2:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_DX), hl
            ret
h_movw_3:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_BX), hl
            ret
h_movw_4:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_SP), hl
            ret
h_movw_5:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_BP), hl
            ret
h_movw_6:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_SI), hl
            ret
h_movw_7:
            pop     de
            pop     hl
            ld      l, d
            ld      (R_DI), hl
            ret

;@block prefix
; ---- prefixes ----
h_es:
            ld      a, low B_ES
            ld      (OVR), a
            ret
h_cs:
            ld      a, low B_CS
            ld      (OVR), a
            ret
h_ss:
            ld      a, low B_SS
            ld      (OVR), a
            ret
h_ds:
            ld      a, low B_DS
            ld      (OVR), a
            ret
h_rep:
            ld      a, #F3
            ld      (REPF), a
            ret
h_repne:
            ld      a, #F2
            ld      (REPF), a
            ret
h_lock:
            ret
; ---- XLAT, LES, LDS ----
h_xlat:
            ld      hl, (R_BX)
            ld      a, (R_AX)
            ld      e, a
            ld      d, 0
            add     hl, de
            SEG_DS
            ld      iy, xl_1
            jp      rd8
xl_1:
            ld      (R_AX), a
            ret
h_les:
            xor     a
            jr      f_lxs
h_lds:
            ld      a, 3
f_lxs:
            ld      (OLDA), a
            pop     af
            ld      (MRM), a
            ld      ix, lxs_1
            jp      ea16
lxs_1:
            ld      (EAOFF), hl
            ld      iy, lxs_2
            jp      rd16
lxs_2:
            GREG16
            ld      (hl), e
            inc     l
            ld      (hl), d
            ld      hl, (EAOFF)
            inc     hl
            inc     hl
            ld      iy, lxs_3
            jp      rd16
lxs_3:
            ld      a, (OLDA)
            ld      iy, nexti
            jp      setseg

;@block bcd
; ---- DAA DAS AAA AAS AAM AAD ----
h_daa:
h_das:
            ex      af, af'
            ld      a, (R_AX)
            daa
            ld      (R_AX), a
            ex      af, af'
            ret
h_aaa:
            ld      a, 0
            jr      f_aa
h_aas:
            ld      a, 1
f_aa:
            ld      (OLDA), a
            GETF
            ld      a, (R_AX)
            and     #0F
            cp      10
            jr      nc, aa_y
            bit     4, l
            jr      nz, aa_y
            ld      a, (R_AX)
            and     #0F
            ld      (R_AX), a
            ld      a, l
            and     #EE
            ld      l, a
            SETF
            ret
aa_y:
            ld      a, (OLDA)
            or      a
            ld      a, (R_AX)
            jr      nz, aa_s
            add     a, 6
            and     #0F
            ld      (R_AX), a
            ld      a, (R_AX + 1)
            inc     a
            jr      aa_e
aa_s:
            sub     6
            and     #0F
            ld      (R_AX), a
            ld      a, (R_AX + 1)
            dec     a
aa_e:
            ld      (R_AX + 1), a
            ld      a, l
            or      #11
            ld      l, a
            SETF
            ret
h_aam:
            pop     de
            ld      a, d
            or      a
            jp      z, x_div0
            ld      c, a
            ld      a, (R_AX)
            ld      b, 0
aam_l:
            cp      c
            jr      c, aam_e
            sub     c
            inc     b
            jr      aam_l
aam_e:
            ld      (R_AX), a
            ld      c, a
            ld      a, b
            ld      (R_AX + 1), a
            ld      a, c
            add     a, 0
            ex      af, af'
            ret
h_aad:
            pop     de
            ld      a, (R_AX + 1)
            ld      b, a
            ld      a, (R_AX)
            inc     b
aad_l:
            dec     b
            jr      z, aad_e
            add     a, d
            jr      aad_l
aad_e:
            ld      (R_AX), a
            ld      c, a
            xor     a
            ld      (R_AX + 1), a
            ld      a, c
            add     a, 0
            ex      af, af'
            ret

;@block grpf6
; ---- F6: /0 TEST Eb,Ib /2 NOT /3 NEG /4 MUL /5 IMUL /6 DIV /7 IDIV ----
h_f6:
            pop     af
            ld      (MRM), a
            ld      ix, gf6_1
            jp      ea8
gf6_1:
            ld      (EAOFF), hl
            jr      c, gf6_r
            ld      iy, gf6_2
            jp      rd8
gf6_r:
            ld      a, (hl)
            ld      b, 1
            jr      gf6_3
gf6_2:
            ld      b, 0
gf6_3:
            ld      c, a
            ld      a, b
            ld      (OLDA), a
            ld      a, (MRM)
            and     #38
            jr      z, f6_test
            cp      #10
            jr      z, f6_not
            cp      #18
            jr      z, f6_neg
            cp      #20
            jp      z, f6_mul
            cp      #28
            jp      z, f6_imul
            cp      #30
            jp      z, f6_div
            cp      #38
            jp      z, f6_idiv
            jp      h_bad
f6_test:
            pop     de
            ld      e, d
            ld      d, c
            jp      c8_test
f6_not:
            ld      a, c
            cpl
            ld      c, a
            jr      f6_put
f6_neg:
            ld      a, c
            neg
            ld      c, a
            ex      af, af'
f6_put:
            ld      a, (OLDA)
            or      a
            jp      nz, fe8_rw
            jp      fe8_w
f6_mul:                             ; AX = AL x C
            ld      a, (R_AX)
            ld      l, a
            ld      h, 0
            ld      e, c
            ld      d, 0
            ld      ix, f6m_1
            jp      umul16
f6m_1:
            ld      (R_AX), hl
            ld      a, h
            jr      f6_cof
f6_imul:                            ; AX = AL x C, signed
            ld      a, (R_AX)
            ld      l, a
            rla
            sbc     a, a
            ld      h, a
            ld      e, c
            ld      a, c
            rla
            sbc     a, a
            ld      d, a
            ld      ix, f6i_1
            jp      umul16
f6i_1:
            ld      (R_AX), hl
            ld      a, l
            rla
            sbc     a, a
            xor     h               ; (AH not AL's sign: CF OF)
f6_cof:                             ; CF = OF = (A not 0); A' = AL
            or      a
            ld      a, (R_AX)
            ld      h, a
            ld      l, 0
            jr      z, f6c_1
            ld      l, #05
f6c_1:
            SETF
            ret

;@block grpf6b
f6_div:                             ; AL = AX / C, AH = the remainder
            ld      a, c
            or      a
            jp      z, x_div0
            ld      b, 0
            ld      hl, 0
            ld      de, (R_AX)
            ld      ix, f6d_1
            jp      udiv
f6d_1:
            ld      a, d
            or      a
            jp      nz, x_div0
            ld      a, e
            ld      (R_AX), a
            ld      a, l
            ld      (R_AX + 1), a
            ret
f6_idiv:
            ld      a, c
            or      a
            jp      z, x_div0
            ld      hl, (R_AX)
            ld      a, h
            and     #80
            ld      b, a            ; the dividend's sign
            jr      z, f6v_1
            ex      de, hl
            ld      hl, 0
            or      a
            sbc     hl, de
f6v_1:
            ex      de, hl          ; DE = |AX|
            ld      a, c
            xor     b
            and     #80
            ld      (DSGN), a       ; bit 7: the quotient negative
            ld      a, b
            ld      (OLDA), a       ; the remainder's sign
            ld      a, c
            bit     7, a
            jr      z, f6v_2
            neg
f6v_2:
            ld      c, a
            ld      b, 0
            ld      hl, 0
            ld      ix, f6v_3
            jp      udiv
f6v_3:                              ; DE = |q|, HL = |r|
            ld      a, d
            or      a
            jp      nz, x_div0
            ld      a, (DSGN)
            or      a
            ld      a, e
            jr      z, f6v_p
            cp      #81
            jp      nc, x_div0
            neg
            jr      f6v_q
f6v_p:
            cp      #80
            jp      nc, x_div0
f6v_q:
            ld      (R_AX), a
            ld      a, (OLDA)
            or      a
            ld      a, l
            jr      z, f6v_r
            neg
f6v_r:
            ld      (R_AX + 1), a
            ret

;@block math
; HL x DE -> DE:HL (unsigned 32-bit); via IX
umul16:
            ld      b, h
            ld      c, l
            ld      hl, 0
            ld      a, 16
um_l:
            add     hl, hl
            rl      e
            rl      d
            jr      nc, um_n
            add     hl, bc
            jr      nc, um_n
            inc     de
um_n:
            dec     a
            jr      nz, um_l
            jp      (ix)
; HL:DE / BC (HL < BC) -> DE = the quotient, HL = the remainder; via IX
udiv:
            ld      a, 16
ud_l:
            sla     e
            rl      d
            adc     hl, hl
            jr      c, ud_s
            or      a
            sbc     hl, bc
            jr      nc, ud_1
            add     hl, bc
            jr      ud_n
ud_s:
            or      a
            sbc     hl, bc
ud_1:
            inc     e
ud_n:
            dec     a
            jr      nz, ud_l
            jp      (ix)
; DE:HL = -DE:HL; via IY
neg32:
            ld      a, l
            cpl
            ld      l, a
            ld      a, h
            cpl
            ld      h, a
            ld      a, e
            cpl
            ld      e, a
            ld      a, d
            cpl
            ld      d, a
            inc     hl
            ld      a, h
            or      l
            jr      nz, n32_1
            inc     de
n32_1:
            jp      (iy)

;@block grpf7
; ---- F7: /0 TEST Ev,Iv /2 NOT /3 NEG /4 MUL /5 IMUL /6 DIV /7 IDIV ----
h_f7:
            pop     af
            ld      (MRM), a
            ld      ix, gf7_1
            jp      ea16
gf7_1:
            ld      (EAOFF), hl
            jr      c, gf7_r
            ld      iy, gf7_2
            jp      rd16
gf7_r:
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            ld      a, 1
            jr      gf7_3
gf7_2:
            xor     a
gf7_3:
            ld      (OLDA), a
            ld      (DVS), de       ; the operand
            ld      a, (MRM)
            and     #38
            jr      z, f7_test
            cp      #10
            jr      z, f7_not
            cp      #18
            jr      z, f7_neg
            cp      #20
            jp      z, f7_mul
            cp      #28
            jp      z, f7_imul
            cp      #30
            jp      z, f7_div
            cp      #38
            jp      z, f7_idiv
            jp      h_bad
f7_test:
            ex      de, hl
            pop     de
            ld      a, d
            pop     de
            ld      e, a
            jp      c16_test
f7_not:
            ld      a, e
            cpl
            ld      l, a
            ld      a, d
            cpl
            ld      h, a
            jr      f7_put
f7_neg:
            ld      hl, 0
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
f7_put:
            ld      a, (OLDA)
            or      a
            jp      nz, fev_rw
            jp      fev_w
f7_mul:
            ld      hl, (R_AX)
            ld      ix, f7m_1
            jp      umul16
f7m_1:
            ld      (R_AX), hl
            ld      (R_DX), de
            ld      a, d
            or      e
            jr      f7_cof
f7_cof:                             ; CF = OF = (A not 0)
            or      a
            ld      a, (R_AX)
            ld      h, a
            ld      l, 0
            jr      z, f7c_1
            ld      l, #05
f7c_1:
            SETF
            ret

;@block grpf7b
f7_imul:                            ; DX:AX = AX x Ev, signed
            ld      hl, (R_AX)
            ld      a, h
            xor     d
            ld      (DSGN), a
            bit     7, h
            jr      z, f7i_1
            ld      a, l
            cpl
            ld      l, a
            ld      a, h
            cpl
            ld      h, a
            inc     hl
f7i_1:
            bit     7, d
            jr      z, f7i_2
            ld      a, e
            cpl
            ld      e, a
            ld      a, d
            cpl
            ld      d, a
            inc     de
f7i_2:
            ld      ix, f7i_3
            jp      umul16
f7i_3:
            ld      a, (DSGN)
            rla
            jr      nc, f7i_4
            ld      iy, f7i_4
            jp      neg32
f7i_4:
            ld      (R_AX), hl
            ld      (R_DX), de
            ld      a, h            ; DX not AX's sign extended: CF OF
            rla
            sbc     a, a
            ld      b, a
            xor     d
            ld      c, a
            ld      a, b
            xor     e
            or      c
            jp      f7_cof
f7_div:                             ; AX = DX:AX / Ev, DX = the remainder
            ld      a, d
            or      e
            jp      z, x_div0
            ld      b, d
            ld      c, e
            ld      hl, (R_DX)
            or      a
            sbc     hl, bc
            jp      nc, x_div0      ; (the quotient too big)
            add     hl, bc
            ld      de, (R_AX)
            ld      ix, f7d_1
            jp      udiv
f7d_1:
            ld      (R_AX), de
            ld      (R_DX), hl
            ret

;@block grpf7c
f7_idiv:
            ld      a, d
            or      e
            jp      z, x_div0
            ld      hl, (R_DX)
            ld      a, h
            and     #80
            ld      (OLDA), a       ; the remainder's sign
            xor     d
            and     #80
            ld      (DSGN), a       ; the quotient's
            bit     7, d            ; |divisor|
            jr      z, f7v_1
            ld      a, e
            cpl
            ld      e, a
            ld      a, d
            cpl
            ld      d, a
            inc     de
f7v_1:
            ld      (DVS), de
            ld      de, (R_DX)      ; |dividend| (DE:HL)
            ld      hl, (R_AX)
            ld      a, (OLDA)
            or      a
            jr      z, f7v_2
            ld      iy, f7v_2
            jp      neg32
f7v_2:
            ex      de, hl          ; HL:DE
            ld      bc, (DVS)
            or      a
            sbc     hl, bc
            jp      nc, x_div0
            add     hl, bc
            ld      ix, f7v_3
            jp      udiv
f7v_3:                              ; DE = |q|, HL = |r|
            ld      a, (DSGN)
            or      a
            jr      z, f7v_p
            ld      a, d            ; |q| at most &8000
            cp      #80
            jr      c, f7v_n
            jp      nz, x_div0
            ld      a, e
            or      a
            jp      nz, x_div0
f7v_n:
            ld      a, e
            cpl
            ld      e, a
            ld      a, d
            cpl
            ld      d, a
            inc     de
            jr      f7v_q
f7v_p:
            bit     7, d
            jp      nz, x_div0
f7v_q:
            ld      (R_AX), de
            ld      a, (OLDA)
            or      a
            jr      z, f7v_r
            ex      de, hl
            ld      hl, 0
            or      a
            sbc     hl, de
f7v_r:
            ld      (R_DX), hl
            ret

;@block shift1
; ---- D0 Eb,1  D1 Ev,1  D2 Eb,CL  D3 Ev,CL: /0 ROL /1 ROR /2 RCL /3 RCR /4 SHL /5 SHR /6 SAL /7 SAR ----
h_d0:
            ld      a, #01
            jr      f_sh
h_d1:
            ld      a, #81
            jr      f_sh
h_d2:
            xor     a
            jr      f_sh
h_d3:
            ld      a, #80
f_sh:
            ld      (SHOP), a
            pop     af
            ld      (MRM), a
            ld      ix, sh_1
            ld      b, a
            ld      a, (SHOP)
            rla
            ld      a, b
            jp      c, ea16
            jp      ea8
sh_1:
            ld      (EAOFF), hl
            ld      a, 0
            jr      nc, sh_m
            inc     a
            ld      (OLDA), a       ; 1: a register
            ld      e, (hl)
            inc     l
            ld      d, (hl)
            jr      sh_v
sh_m:
            ld      (OLDA), a
            ld      a, (SHOP)
            rla
            jr      c, sh_m16
            ld      iy, sh_m8
            jp      rd8
sh_m8:
            ld      e, a
            jr      sh_v
sh_m16:
            ld      iy, sh_v
            jp      rd16
sh_v:                               ; DE = the value (8-bit: E)
            ld      a, (SHOP)
            rla
            jr      c, sh_v1
            ld      d, 0
sh_v1:
            ld      (DVS), de       ; (the value before)
            ld      a, (SHOP)
            rra
            ld      b, 1
            jr      c, sh_c
            ld      a, (R_CX)
            or      a
            ret     z               ; (a count of 0: nothing)
            ld      b, a
sh_c:
            GETF
            ld      a, l
            ld      (OLDF), a
            ld      a, h
            ld      (OLDAA), a
            ld      a, (MRM)
            rrca
            rrca
            and     #0E
            ld      e, a
            ld      a, (SHOP)
            rla
            ld      a, e
            jr      nc, sh_t8
            add     a, 16
sh_t8:
            ld      e, a
            ld      d, 0
            ld      hl, shtab
            add     hl, de
            ld      a, (hl)
            inc     hl
            ld      h, (hl)
            ld      l, a
            ld      (sh_go + 1), hl
            ld      hl, (DVS)
            ld      a, (OLDF)
            rra                     ; C = CF (RCL / RCR take it in)
sh_go:
            jp      0
shtab:      dw      s8_rol, s8_ror, s8_rcl, s8_rcr, s8_shl, s8_shr, s8_shl, s8_sar
            dw      s16_rol, s16_ror, s16_rcl, s16_rcr, s16_shl, s16_shr, s16_shl, s16_sar

;@block shift2
s8_rol:
            rlc     l
            djnz    s8_rol
            jr      sh_e
s8_ror:
            rrc     l
            djnz    s8_ror
            jr      sh_e
s8_rcl:
            rl      l
            djnz    s8_rcl
            jr      sh_e
s8_rcr:
            rr      l
            djnz    s8_rcr
            jr      sh_e
s8_shl:
            sla     l
            djnz    s8_shl
            jr      sh_e
s8_shr:
            srl     l
            djnz    s8_shr
            jr      sh_e
s8_sar:
            sra     l
            djnz    s8_sar
            jr      sh_e
s16_rol:
            ld      a, h
            rla
            rl      l
            rl      h
            djnz    s16_rol
            jr      sh_e
s16_ror:
            ld      a, l
            rra
            rr      h
            rr      l
            djnz    s16_ror
            jr      sh_e
s16_rcl:
            rl      l
            rl      h
            djnz    s16_rcl
            jr      sh_e
s16_rcr:
            rr      h
            rr      l
            djnz    s16_rcr
            jr      sh_e
s16_shl:
            sla     l
            rl      h
            djnz    s16_shl
            jr      sh_e
s16_shr:
            srl     h
            rr      l
            djnz    s16_shr
            jr      sh_e
s16_sar:
            sra     h
            rr      l
            djnz    s16_sar
sh_e:                               ; C = CF
            ld      a, 0
            rla
            ld      c, a            ; C = CF (bit 0)
            ld      (DVL), hl       ; the result
            ld      a, (SHOP)
            rla
            ld      a, l            ; the result's top byte
            jr      nc, sh_e8
            ld      a, h
sh_e8:
            ld      d, a            ; D: the top byte (bit 7 MSB, bit 6 the next)
            ld      a, (MRM)
            rrca
            rrca
            rrca
            and     7
            ld      e, a            ; the op
            jp      sh_f

;@block shift3
sh_f:                               ; OF into B (0 / 4)
            ld      b, 0
            cp      7
            jr      z, sh_of        ; SAR: 0
            cp      5
            jr      z, sh_ofr       ; SHR: the MSB before
            and     1
            jr      nz, sh_ofx      ; ROR RCR: MSB xor the next
            ld      a, d            ; ROL RCL SHL: MSB xor CF
            rlca
            xor     c
            and     1
            jr      sh_ofs
sh_ofx:
            ld      a, d
            rlca
            xor     d
            rlca
            and     1
            jr      sh_ofs
sh_ofr:
            ld      hl, (DVS)
            ld      a, (SHOP)
            rla
            ld      a, l
            jr      nc, sh_or8
            ld      a, h
sh_or8:
            rlca
            and     1
sh_ofs:
            jr      z, sh_of
            ld      b, 4
sh_of:
            ld      a, e
            cp      4
            jr      nc, sh_fs
            ld      a, (OLDF)       ; rotates: SF ZF AF PF as they were
            and     #D0
            or      b
            or      c
            ld      l, a
            ld      a, (OLDAA)
            ld      h, a
            jr      sh_set
sh_fs:                              ; shifts: SF ZF PF from the result
            ld      hl, (DVL)
            ld      a, (SHOP)
            rla
            jr      c, sh_fs16
            ld      h, 0
sh_fs16:
            ld      a, h
            or      l
            ld      a, 0
            jr      nz, sh_nz
            ld      a, #40
sh_nz:
            or      b
            or      c
            bit     7, d
            jr      z, sh_ns
            or      #80
sh_ns:
            ld      h, l            ; A' = the low byte
            ld      l, a
sh_set:
            SETF
            ld      hl, (DVL)       ; the result back
            ld      a, (OLDA)
            or      a
            jr      z, sh_wm
            ex      de, hl
            ld      hl, (EAOFF)
            ld      (hl), e
            ld      a, (SHOP)
            rla
            ret     nc
            inc     l
            ld      (hl), d
            ret
sh_wm:
            ld      (WVAL), hl
            ld      hl, (EAOFF)
            ld      iy, nexti
            ld      a, (SHOP)
            rla
            jp      c, wr16
            jp      wr8

;@block string1
; ---- string ops: STRD = +- the size, SSRC = the source's segment ----
s_setup:                            ; A = the size; via IX
            ld      (SIZE), a
            ld      e, a
            ld      d, 0
            ld      a, (DFL)
            or      a
            jr      z, ss_1
            ld      hl, 0
            or      a
            sbc     hl, de
            ex      de, hl
ss_1:
            ld      (STRD), de
            ld      a, (OVR)
            or      a
            jr      nz, ss_2
            ld      a, low B_DS
ss_2:
            ld      (SSRC), a
            xor     a
            ld      (OVR), a
            jp      (ix)
; the REP test before each: CX 0 ends it (via IY)
s_rep0:
            ld      a, (REPF)
            or      a
            jr      z, sr_go
            ld      hl, (R_CX)
            ld      a, h
            or      l
            jr      z, s_done
sr_go:
            jp      (iy)
s_done:
            xor     a
            ld      (REPF), a
            ret
; after each: SI / DI on, and with REP: CX - 1 and again (IY: the loop)
s_si:
            ld      hl, (R_SI)
            ld      de, (STRD)
            add     hl, de
            ld      (R_SI), hl
            jp      (ix)
s_di:
            ld      hl, (R_DI)
            ld      de, (STRD)
            add     hl, de
            ld      (R_DI), hl
s_again:
            ld      a, (REPF)
            or      a
            jr      z, s_done
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            jp      (iy)
;@block string2
h_movsb:
            ld      a, 1
            jr      s_movs
h_movsw:
            ld      a, 2
s_movs:
            ld      ix, smv_l
            jp      s_setup
smv_l:
            ld      iy, smv_1
            jp      s_rep0
smv_1:
            ld      a, (SSRC)
            ld      (SEGP), a
            ld      hl, (R_SI)
            ld      a, (SIZE)
            dec     a
            jr      nz, smv_w
            ld      iy, smv_2
            jp      rd8
smv_2:
            ld      (WVAL), a
            ld      a, low B_ES
            ld      (SEGP), a
            ld      hl, (R_DI)
            ld      iy, smv_4
            jp      wr8
smv_w:
            ld      iy, smv_3
            jp      rd16
smv_3:
            ld      (WVAL), de
            ld      a, low B_ES
            ld      (SEGP), a
            ld      hl, (R_DI)
            ld      iy, smv_4
            jp      wr16
smv_4:
            ld      ix, smv_5
            jp      s_si
smv_5:
            ld      iy, smv_l
            jp      s_di
h_stosb:
            ld      a, (REPF)
            or      a
            jr      nz, h_stosb1
            ld      a, low B_ES
            ld      (SEGP), a
            ld      a, (R_AX)
            ld      (WVAL), a
            ld      hl, (R_DI)
            ld      iy, ssb_1
            jp      wr8
ssb_1:
            ld      hl, (R_DI)
            ld      a, (DFL)
            or      a
            jr      nz, ssb_d
            inc     hl
            ld      (R_DI), hl
            ret
ssb_d:
            dec     hl
            ld      (R_DI), hl
            ret
h_stosb1:
            ld      a, 1
            jr      s_stos
h_stosw:
            ld      a, 2
s_stos:
            ld      ix, sst_l
            jp      s_setup
sst_l:
            ld      iy, sst_1
            jp      s_rep0
sst_1:
            ld      a, low B_ES
            ld      (SEGP), a
            ld      hl, (R_AX)
            ld      (WVAL), hl
            ld      hl, (R_DI)
            ld      iy, sst_2
            ld      a, (SIZE)
            dec     a
            jp      z, wr8
            jp      wr16
sst_2:
            ld      iy, sst_l
            jp      s_di

;@block string3
h_lodsb:
            ld      a, (REPF)
            or      a
            jr      nz, h_lodsb1
            SEG_DS
            ld      hl, (R_SI)
            ld      iy, lsb_1
            jp      rd8
lsb_1:
            ld      (R_AX), a
            ld      hl, (R_SI)
            ld      a, (DFL)
            or      a
            jr      nz, lsb_d
            inc     hl
            ld      (R_SI), hl
            ret
lsb_d:
            dec     hl
            ld      (R_SI), hl
            ret
h_lodsb1:
            ld      a, 1
            jr      s_lods
h_lodsw:
            ld      a, 2
s_lods:
            ld      ix, slo_l
            jp      s_setup
slo_l:
            ld      iy, slo_1
            jp      s_rep0
slo_1:
            ld      a, (SSRC)
            ld      (SEGP), a
            ld      hl, (R_SI)
            ld      a, (SIZE)
            dec     a
            jr      nz, slo_w
            ld      iy, slo_2
            jp      rd8
slo_2:
            ld      (R_AX), a
            jr      slo_3
slo_w:
            ld      iy, slo_2w
            jp      rd16
slo_2w:
            ld      (R_AX), de
slo_3:
            ld      ix, slo_4
            jp      s_si
slo_4:
            ld      a, (REPF)
            or      a
            jp      z, s_done
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            jr      slo_l
h_scasb:
            ld      a, 1
            jr      s_scas
h_scasw:
            ld      a, 2
s_scas:
            ld      ix, ssc_l
            jp      s_setup
ssc_l:
            ld      iy, ssc_1
            jp      s_rep0
ssc_1:
            ld      a, low B_ES
            ld      (SEGP), a
            ld      hl, (R_DI)
            ld      iy, ssc_2
            ld      a, (SIZE)
            dec     a
            jp      nz, rd16
            jp      rd8
ssc_2:                              ; A (byte) / DE (word) = [ES:DI]: AL / AX - it
            ld      c, a
            ld      a, (SIZE)
            dec     a
            jr      nz, ssc_w
ssc_b:
            ld      a, (R_AX)
            sub     c
            ex      af, af'
            jr      ssc_3
ssc_w:
            ld      hl, (R_AX)
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
ssc_3:
            ld      hl, (R_DI)
            ld      de, (STRD)
            add     hl, de
            ld      (R_DI), hl
            ld      iy, ssc_l
            jp      s_zrep

;@block string4
; after SCAS / CMPS: REPE goes on while ZF, REPNE while not ZF (and CX)
s_zrep:
            ld      a, (REPF)
            or      a
            jp      z, s_done
            ld      hl, (R_CX)
            dec     hl
            ld      (R_CX), hl
            ld      a, h
            or      l
            jp      z, s_done
            ld      a, (REPF)
            cp      #F3
            jr      nz, szr_ne
            ex      af, af'
            jr      nz, szr_end     ; (REPE, ZF clear: done)
            ex      af, af'
            jp      (iy)            ; (IY: the loop)
szr_ne:
            ex      af, af'
            jr      z, szr_end
            ex      af, af'
            jp      (iy)
szr_end:
            ex      af, af'
            jp      s_done
h_cmpsb:
            ld      a, 1
            jr      s_cmps
h_cmpsw:
            ld      a, 2
s_cmps:
            ld      ix, scm_l
            jp      s_setup
scm_l:
            ld      iy, scm_1
            jp      s_rep0
scm_1:
            ld      a, (SSRC)
            ld      (SEGP), a
            ld      hl, (R_SI)
            ld      iy, scm_2
            ld      a, (SIZE)
            dec     a
            jp      nz, rd16
            jp      rd8
scm_2:
            ld      c, a
            ld      a, (SIZE)
            dec     a
            jr      nz, scm_2w
            ld      e, c
scm_2w:
            ld      (DVS), de       ; [SI]
            ld      a, low B_ES
            ld      (SEGP), a
            ld      hl, (R_DI)
            ld      iy, scm_3
            ld      a, (SIZE)
            dec     a
            jp      nz, rd16
            jp      rd8
scm_3:
            ld      c, a
            ld      hl, (DVS)
            ld      a, (SIZE)
            dec     a
            jr      nz, scm_w
            ld      a, l
            sub     c
            ex      af, af'
            jr      scm_4
scm_w:
            or      a
            sbc     hl, de
            ld      a, l
            ex      af, af'
scm_4:
            ld      ix, scm_5
            jp      s_si
scm_5:
            ld      hl, (R_DI)
            ld      de, (STRD)
            add     hl, de
            ld      (R_DI), hl
            ld      iy, scm_l
            jp      s_zrep

;@block int
; ---- INT: 20h and DOS's 21h (02 06 09 0B 30 4C) ----
h_int:
            pop     de
            ld      a, d
            cp      #21
            jr      z, int21
            cp      #20
            jp      z, x_exit0
            ld      d, a
            ld      e, 0
            ld      a, 4
            jp      tr_io
int21:
            ld      a, (R_AX + 1)
            cp      #02
            jr      z, i21_02
            cp      #06
            jr      z, i21_06
            cp      #09
            jr      z, i21_09
            cp      #4C
            jr      z, i21_4c
            cp      #30
            jr      z, i21_30
            cp      #0B
            jr      z, i21_0b
            ld      e, a
            ld      d, #21
            ld      a, 4
            jp      tr_io
i21_06:
            ld      a, (R_DX)
            cp      #FF
            jr      nz, i21_02
            xor     a               ; (no key: AL 0, ZF 1)
            ld      (R_AX), a
            ex      af, af'
            ret
i21_02:
            ld      a, (R_DX)
            ld      (R_AX), a
            ld      e, a
            xor     a
            ld      iy, nexti
            jp      tr_io
i21_09:
            ld      hl, (R_DX)
i9_l:
            ld      (DVQ), hl
            ld      a, low B_DS
            ld      (SEGP), a
            ld      iy, i9_1
            jp      rd8
i9_1:
            cp      '$'
            jr      z, i9_e
            ld      e, a
            xor     a
            ld      iy, i9_2
            jp      tr_io
i9_2:
            ld      hl, (DVQ)
            inc     hl
            jr      i9_l
i9_e:
            ld      (R_AX), a
            ret
i21_4c:
            ld      a, (R_AX)
            ld      e, a
            ld      a, 1
            jp      tr_io
i21_30:
            ld      hl, #0005
            ld      (R_AX), hl
            ld      hl, 0
            ld      (R_BX), hl
            ld      (R_CX), hl
            ret
i21_0b:
            xor     a
            ld      (R_AX), a
            ret
x_notgt:                            ; (a branch to what the build didn't find)
            ld      hl, #FFFF
            ld      a, 3
            jp      tr_io
h_hlt:
x_exit0:
            ld      e, 0
            ld      a, 1
            jp      tr_io
x_div0:
            ld      a, 5
            jp      tr_io
h_bad:                              ; (an opcode with no handler: its word is just behind SP)
            ld      hl, 0
            add     hl, sp
            dec     hl
            ld      e, (hl)
            dec     hl
            ld      a, 2
            jp      tr_io

;@block nboot
            ifdef   NEXT
; ---- the Next: the loader (src/n86nex.asm, in bank 5) maps the other slots and comes here ----
nboot:
            ld      bc, #243B
            ld      a, #53
            out     (c), a
            inc     b
            ld      a, CODEP + 3
            out     (c), a
            jp      start
            endif
;@block io1
; ---- io (A: 0 a character E, 1 exit E, 2 no handler for opcode E at HL, 3 IP HL not in the
; image, 4 INT D AH E not supported, 5 divide error), with a stack of its own; the screen put in
; view meanwhile (CPC: C0, main RAM's &4000; Next: the ULA, bank 5, in slots 2 and 3); back via
; IY. It never touches AF'.
tr_io:
            ld      (SPS2), sp
            ld      sp, IOSTK
            push    af
            push    de
            push    hl
            ifdef   CPC
            ld      bc, #7FC0
            out     (c), c
            else
            ld      a, 10
            ld      c, 11
            call    nmap
            endif
            pop     hl
            pop     de
            pop     af
            call    nio_do
            ifdef   CPC
            ld      bc, (CURCFG)
            out     (c), c
            else
            ld      a, (CURPG)
            ld      c, CODEP + 3
            call    nmap
            endif
            ld      sp, (SPS2)
            jp      (iy)
            ifdef   NEXT
nmap:                               ; slots 2, 3 = pages A, C
            push    bc
            ld      e, a
            ld      bc, #243B
            ld      a, #52
            out     (c), a
            inc     b
            out     (c), e
            pop     de
            ld      bc, #243B
            ld      a, #53
            out     (c), a
            inc     b
            out     (c), e
            ret
            endif
nio_do:
            or      a
            jp      z, nputc
            push    af
            push    de
            push    hl
            ld      hl, nm_nl
            call    nputs
            pop     hl
            pop     de
            pop     af
            cp      1
            jr      z, nx_exit
            cp      2
            jr      z, nx_bad
            cp      3
            jp      z, nx_unm
            cp      4
            jp      z, nx_int
            ld      hl, nm_div
            call    nputs
            jp      nx_stop
nx_exit:
            push    de
            ld      hl, nm_exit
            call    nputs
            pop     de
            ld      a, e
            call    nhex2
            jp      nx_stop
nx_bad:
            push    hl
            push    de
            ld      hl, nm_bad
            call    nputs
            pop     de
            ld      a, e
            call    nhex2
            ld      hl, nm_at
            call    nputs
            pop     hl
            call    nhex4
            jp      nx_stop

;@block nio2
nx_unm:
            push    hl
            ld      hl, nm_unm
            call    nputs
            pop     hl
            call    nhex4
            jr      nx_stop
nx_int:
            push    de
            ld      hl, nm_int
            call    nputs
            pop     de
            push    de
            ld      a, d
            call    nhex2
            ld      hl, nm_ah
            call    nputs
            pop     de
            ld      a, e
            call    nhex2
nx_stop:
            ld      a, ']'
            call    nputa
n_halt:
            di
            halt
            jr      n_halt
nhex4:
            ld      a, h
            call    nhex2
            ld      a, l
nhex2:
            push    af
            rrca
            rrca
            rrca
            rrca
            call    nhex1
            pop     af
nhex1:
            and     #0F
            add     a, '0'
            cp      '9' + 1
            jr      c, nputa
            add     a, 7
            jr      nputa
nputs:
            ld      a, (hl)
            or      a
            ret     z
            push    hl
            call    nputa
            pop     hl
            inc     hl
            jr      nputs
nputa:
            ld      e, a
nputc:                              ; E: a character (CR, LF, BS understood)
            ld      a, e
            cp      13
            jr      z, n_cr
            cp      10
            jr      z, n_lf
            cp      8
            jr      z, n_bs
            cp      32
            ret     c
            cp      128
            ret     nc
            jp      n_draw
n_cr:
            xor     a
            ld      (NCOL), a
            ret
n_bs:
            ld      a, (NCOL)
            or      a
            ret     z
            dec     a
            ld      (NCOL), a
            ret
n_lf:
            ld      a, (NROW)
            inc     a
            cp      ROWS
            jr      c, n_lf1
            call    n_scroll
            ld      a, ROWS - 1
n_lf1:
            ld      (NROW), a
            ret
nm_nl:      db      13, 10, '[', 0
nm_exit:    db      "exit ", 0
nm_bad:     db      "no handler for ", 0
nm_at:      db      " at ", 0
nm_unm:     db      "not in the image: IP ", 0
nm_int:     db      "INT ", 0
nm_ah:      db      " AH ", 0
nm_div:     db      "divide error", 0

;@block nio3
            ifdef   NEXT
n_draw:                             ; A = the character at NROW, NCOL
            sub     32
            ld      l, a
            ld      h, 0
            add     hl, hl
            add     hl, hl
            add     hl, hl
            ld      de, FONT
            add     hl, de
            ex      de, hl          ; DE = its 8 bytes
            ld      a, (NROW)
            call    n_rowad
            ld      a, (NCOL)
            or      l
            ld      l, a
            ld      b, 8
nd_l:
            ld      a, (de)
            ld      (hl), a
            inc     de
            inc     h
            djnz    nd_l
            ld      a, (NCOL)
            inc     a
            cp      COLS
            jr      c, nd_1
            call    n_cr
            call    n_lf
            ret
nd_1:
            ld      (NCOL), a
            ret
n_rowad:                            ; HL = the ULA address of row A, column 0
            ld      h, a
            and     #18
            or      #40
            ld      b, a
            ld      a, h
            and     7
            rrca
            rrca
            rrca
            ld      l, a
            ld      h, b
            ret
n_scroll:                           ; rows 1-23 up one, row 23 cleared
            xor     a
nsc_r:
            push    af
            call    n_rowad
            ex      de, hl          ; DE = row r
            pop     af
            push    af
            inc     a
            call    n_rowad         ; HL = row r + 1
            ld      b, 8
nsc_l:
            push    bc
            push    de
            push    hl
            ld      bc, 32
            ldir
            pop     hl
            pop     de
            pop     bc
            inc     h
            inc     d
            djnz    nsc_l
            pop     af
            inc     a
            cp      23
            jr      c, nsc_r
            call    n_rowad
            ld      b, 8
nsc_c:
            push    bc
            push    hl
            ld      d, h
            ld      e, l
            inc     e
            ld      (hl), 0
            ld      bc, 31
            ldir
            pop     hl
            pop     bc
            inc     h
            djnz    nsc_c
            ret
            endif


;@block cio
            ifdef   CPC
; the CPC's screen: mode 1, 40 x 25 at &4000 (pen 1)
n_draw:                             ; A = the character at NROW, NCOL
            sub     32
            ld      l, a
            ld      h, 0
            add     hl, hl
            add     hl, hl
            add     hl, hl
            ld      de, FONT
            add     hl, de
            ex      de, hl          ; DE = its 8 bytes
            ld      a, (NROW)
            ld      l, a
            ld      h, 0
            add     hl, hl
            add     hl, hl
            ld      c, l
            ld      b, h
            add     hl, hl
            add     hl, hl
            add     hl, bc          ; x 20
            add     hl, hl
            add     hl, hl          ; x 80
            ld      a, (NCOL)
            add     a, a
            ld      c, a
            ld      b, #40
            add     hl, bc
            ld      b, 8
cd_l:
            ld      a, (de)
            and     #F0
            ld      (hl), a
            inc     hl
            ld      a, (de)
            add     a, a
            add     a, a
            add     a, a
            add     a, a
            ld      (hl), a
            dec     hl
            ld      a, h
            add     a, 8
            ld      h, a
            inc     de
            djnz    cd_l
            ld      a, (NCOL)
            inc     a
            cp      COLS
            jr      c, cd_1
            call    n_cr
            jp      n_lf
cd_1:
            ld      (NCOL), a
            ret
n_scroll:                           ; each of the 8 lines' blocks: rows 1-24 up one, row 24 cleared
            ld      hl, #4000 + 80
            ld      de, #4000
            ld      a, 8
cs_l:
            push    af
            push    hl
            push    de
            ld      bc, 24 * 80
            ldir
            ld      h, d
            ld      l, e
            inc     de
            ld      (hl), 0
            ld      bc, 79
            ldir
            pop     de
            pop     hl
            ld      a, d
            add     a, 8
            ld      d, a
            ld      a, h
            add     a, 8
            ld      h, a
            pop     af
            dec     a
            jr      nz, cs_l
            ret
            endif

;@block boot2 hi
            ifdef   CPC
; ---- the CPC's boot (src/n86boot.asm) ends here: &8000-&FFFF are in place, the window has the
; code's &0000-&3FFF (expansion bank 0's first block) ----
boot2:
            ld      hl, #4000
            ld      de, #0000
            ld      bc, #4000
            ldir
            ld      bc, #7FC0       ; the screen (main RAM's &4000) cleared
            out     (c), c
            ld      hl, #4000
            ld      de, #4001
            ld      bc, #3FFF
            ld      (hl), 0
            ldir
            ld      bc, #BC0C       ; the CRTC: the screen at &4000
            out     (c), c
            ld      bc, #BD10
            out     (c), c
            ld      bc, #BC0D
            out     (c), c
            ld      bc, #BD00
            out     (c), c
            ld      bc, #7F8D       ; mode 1, both ROMs off
            out     (c), c
            ld      bc, #7F00       ; pen 0 black, pen 1 bright white, the border black
            out     (c), c
            ld      c, #54
            out     (c), c
            ld      bc, #7F01
            out     (c), c
            ld      c, #4B
            out     (c), c
            ld      bc, #7F10
            out     (c), c
            ld      c, #54
            out     (c), c
            jp      start
            endif

;@block smc1
            ifdef   SMC
; ---- the SMC build: a write (A bytes at TOFF in SEGP's segment, the values from WVAL) to the
; program's code changes the image too: the byte map (the expansion's: 4 bytes a code byte -
; its word's address in the image, its kind, 0) says where. Kinds: 0 an operand byte (the
; word's high byte), 1 an opcode (the window's: its handler's address), 2 a rel8 (the target
; re-baked), 3 / 4 a rel16's low / high byte (likewise). Via IY ----
smc_chk:
            ld      (SMCN), a
            ld      (SMCIY), iy
            ld      a, (SEGP)       ; the code's segment? (SEGP's base is CS's)
            ld      l, a
            ld      h, high VARS
            ld      de, B_CS
            ld      b, 3
sc_s:
            ld      a, (de)
            cp      (hl)
            jp      nz, sc_out
            inc     e
            inc     l
            djnz    sc_s
            ld      hl, (TOFF)
            ld      (SMCO), hl
            ld      a, (WVAL)
            ld      (SMCV), a
sc_l:
            ld      hl, (SMCO)
            ld      de, (CODELO)
            or      a
            sbc     hl, de
            jp      c, sc_n
            ld      de, (CODELEN)
            or      a
            sbc     hl, de
            jp      nc, sc_n
            add     hl, de
            add     hl, hl
            add     hl, hl          ; its entry
            ifdef   CPC
            ld      a, h
            rlca
            rlca
            and     3
            add     a, #DC          ; (expansion bank 3)
            ld      c, a
            ld      b, #7F
            out     (c), c
            ld      a, h
            and     #3F
            else
            ld      a, h
            rlca
            rlca
            rlca
            and     7
            add     a, 50           ; (pages 50-57)
            ld      bc, #243B
            ld      e, #52
            out     (c), e
            inc     b
            out     (c), a
            ld      a, h
            and     #1F
            endif
            or      #40
            ld      h, a
            ld      e, (hl)
            inc     hl
            ld      d, (hl)
            inc     hl
            ld      a, (hl)
            ld      (SMCP), de
            ld      (SMCK), a
            ld      iy, sc_w
            jp      win_back
sc_w:
            ld      hl, (SMCP)
            ld      a, h
            or      l
            jr      z, sc_n         ; (not in the image: data)
            ld      a, (SMCK)
            or      a
            jr      z, sc_plain
            dec     a
            jr      z, sc_op
            dec     a
            jp      z, sc_rel8
            jp      sc_rel16
sc_plain:
            inc     hl
            ld      a, (SMCV)
            ld      (hl), a
            jr      sc_n
sc_op:
            ld      a, (SMCV)
            cp      #40
            jr      c, sc_p0
            ifdef   CPC
            cp      #80
            else
            cp      #60
            endif
            jr      nc, sc_p0
            sub     #40
            add     a, a
            add     a, low HTAB
            ld      e, a
            ld      d, high HTAB
            ld      a, (de)
            ld      (hl), a
            inc     e
            inc     hl
            ld      a, (de)
            ld      (hl), a
            jr      sc_n
sc_p0:
            ld      (hl), 0
            inc     hl
            ld      a, (SMCV)
            ld      (hl), a
sc_n:                               ; the next byte?
            ld      hl, SMCN
            dec     (hl)
            jr      z, sc_out
            ld      hl, (SMCO)
            inc     hl
            ld      (SMCO), hl
            ld      a, (WVAL + 1)
            ld      (SMCV), a
            jp      sc_l
sc_out:
            ld      iy, (SMCIY)
            jp      (iy)
            endif

;@block smc2
            ifdef   SMC
sc_rel8:                            ; the target: the offset + 1 + the rel8
            ld      a, (SMCV)
            ld      e, a
            rla
            sbc     a, a
            ld      d, a
            ld      hl, (SMCO)
            inc     hl
            add     hl, de
            jr      sc_tgt
sc_rel16:                           ; the instruction's start: the offset - 1 (kind 3) / - 2 (4)
            ld      hl, (SMCO)
            dec     hl
            ld      a, (SMCK)
            cp      4
            jr      nz, sc_r1
            dec     hl
sc_r1:
            ld      (SMCO), hl      ; (its start, for now)
            inc     hl
            ld      a, low B_CS
            ld      (SEGP), a
            ld      iy, sc_r2
            jp      rd16
sc_r2:                              ; DE = the rel16: the target = start + 3 + it
            ld      hl, (SMCO)
            inc     hl
            inc     hl
            inc     hl
            add     hl, de
            ld      a, (SMCK)       ; (the offset back as it was)
            ld      bc, (SMCO)
            inc     bc
            cp      4
            jr      nz, sc_r3
            inc     bc
sc_r3:
            ld      (SMCO), bc
sc_tgt:
            ld      ix, sc_t1
            jp      map_find
sc_t1:
            ex      de, hl
            ld      hl, (SMCP)
            ld      (hl), e
            inc     hl
            ld      (hl), d
            jp      sc_n
            endif

; ---- the stubs: opcode -> handler (tools/mk86.js puts JP handler at &NN00; the rest: h_bad) ----
;@op 00 h_e8_0
;@op 01 h_ev_0
;@op 02 h_g8_0
;@op 03 h_gv_0
;@op 04 h_al_0
;@op 05 h_ax_0
;@op 06 h_push_es
;@op 07 h_pop_es
;@op 08 h_e8_1
;@op 09 h_ev_1
;@op 0A h_g8_1
;@op 0B h_gv_1
;@op 0C h_al_1
;@op 0D h_ax_1
;@op 0E h_push_cs
;@op 10 h_e8_2
;@op 11 h_ev_2
;@op 12 h_g8_2
;@op 13 h_gv_2
;@op 14 h_al_2
;@op 15 h_ax_2
;@op 16 h_push_ss
;@op 17 h_pop_ss
;@op 18 h_e8_3
;@op 19 h_ev_3
;@op 1A h_g8_3
;@op 1B h_gv_3
;@op 1C h_al_3
;@op 1D h_ax_3
;@op 1E h_push_ds
;@op 1F h_pop_ds
;@op 20 h_e8_4
;@op 21 h_ev_4
;@op 22 h_g8_4
;@op 23 h_gv_4
;@op 24 h_al_4
;@op 25 h_ax_4
;@op 26 h_es
;@op 27 h_daa
;@op 28 h_e8_5
;@op 29 h_ev_5
;@op 2A h_g8_5
;@op 2B h_gv_5
;@op 2C h_al_5
;@op 2D h_ax_5
;@op 2E h_cs
;@op 2F h_das
;@op 30 h_e8_6
;@op 31 h_ev_6
;@op 32 h_g8_6
;@op 33 h_gv_6
;@op 34 h_al_6
;@op 35 h_ax_6
;@op 36 h_ss
;@op 37 h_aaa
;@op 38 h_e8_7
;@op 39 h_ev_7
;@op 3A h_g8_7
;@op 3B h_gv_7
;@op 3C h_al_7
;@op 3D h_ax_7
;@op 3E h_ds
;@op 3F h_aas
;@op 40 h_inc_0
;@op 41 h_inc_1
;@op 42 h_inc_2
;@op 43 h_inc_3
;@op 44 h_inc_4
;@op 45 h_inc_5
;@op 46 h_inc_6
;@op 47 h_inc_7
;@op 48 h_dec_0
;@op 49 h_dec_1
;@op 4A h_dec_2
;@op 4B h_dec_3
;@op 4C h_dec_4
;@op 4D h_dec_5
;@op 4E h_dec_6
;@op 4F h_dec_7
;@op 50 h_push_0
;@op 51 h_push_1
;@op 52 h_push_2
;@op 53 h_push_3
;@op 54 h_push_sp
;@op 55 h_push_5
;@op 56 h_push_6
;@op 57 h_push_7
;@op 58 h_pop_0
;@op 59 h_pop_1
;@op 5A h_pop_2
;@op 5B h_pop_3
;@op 5C h_pop_4
;@op 5D h_pop_5
;@op 5E h_pop_6
;@op 5F h_pop_7
;@op 70 h_jo
;@op 71 h_jno
;@op 72 h_jb
;@op 73 h_jnb
;@op 74 h_jz
;@op 75 h_jnz
;@op 76 h_jbe
;@op 77 h_ja
;@op 78 h_js
;@op 79 h_jns
;@op 7A h_jp
;@op 7B h_jnp
;@op 7C h_jl
;@op 7D h_jge
;@op 7E h_jle
;@op 7F h_jg
;@op 80 h_80
;@op 81 h_81
;@op 82 h_80
;@op 83 h_83
;@op 84 h_84
;@op 85 h_85
;@op 86 h_86
;@op 87 h_87
;@op 88 h_88
;@op 89 h_89
;@op 8A h_8a
;@op 8B h_8b
;@op 8C h_8c
;@op 8D h_8d
;@op 8E h_8e
;@op 8F h_8f
;@op 90 h_nop
;@op 91 h_xchg_1
;@op 92 h_xchg_2
;@op 93 h_xchg_3
;@op 94 h_xchg_4
;@op 95 h_xchg_5
;@op 96 h_xchg_6
;@op 97 h_xchg_7
;@op 98 h_cbw
;@op 99 h_cwd
;@op 9B h_nop
;@op 9C h_pushf
;@op 9D h_popf
;@op 9E h_sahf
;@op 9F h_lahf
;@op A0 h_a0
;@op A1 h_a1
;@op A2 h_a2
;@op A3 h_a3
;@op A4 h_movsb
;@op A5 h_movsw
;@op A6 h_cmpsb
;@op A7 h_cmpsw
;@op A8 h_a8
;@op A9 h_a9
;@op AA h_stosb
;@op AB h_stosw
;@op AC h_lodsb
;@op AD h_lodsw
;@op AE h_scasb
;@op AF h_scasw
;@op B0 h_movb_0
;@op B1 h_movb_1
;@op B2 h_movb_2
;@op B3 h_movb_3
;@op B4 h_movb_4
;@op B5 h_movb_5
;@op B6 h_movb_6
;@op B7 h_movb_7
;@op B8 h_movw_0
;@op B9 h_movw_1
;@op BA h_movw_2
;@op BB h_movw_3
;@op BC h_movw_4
;@op BD h_movw_5
;@op BE h_movw_6
;@op BF h_movw_7
;@op C2 h_retn
;@op C3 h_ret
;@op C4 h_les
;@op C5 h_lds
;@op C6 h_c6
;@op C7 h_c7
;@op CD h_int
;@op D0 h_d0
;@op D1 h_d1
;@op D2 h_d2
;@op D3 h_d3
;@op D4 h_aam
;@op D5 h_aad
;@op D7 h_xlat
;@op E0 h_loopnz
;@op E1 h_loopz
;@op E2 h_loop
;@op E3 h_jcxz
;@op E8 h_call
;@op E9 h_jmp
;@op EB h_jmp
;@op F0 h_lock
;@op F2 h_repne
;@op F3 h_rep
;@op F4 h_hlt
;@op F5 h_cmc
;@op F6 h_f6
;@op F7 h_f7
;@op F8 h_clc
;@op F9 h_stc
;@op FA h_nop
;@op FB h_nop
;@op FC h_cld
;@op FD h_std
;@op FE h_fe
;@op FF h_ff
