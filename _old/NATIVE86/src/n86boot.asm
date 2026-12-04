; src/n86boot.asm - NATIVE86 on the CPC: the boot (CALLed from BASIC at &2000, the firmware still
; there). Puts the code's 8K pieces (N86C0 1 4 5 6 7.BIN: &0000-&3FFF and &8000-&FFFF) in
; expansion bank 0 for now, the program's segment (N86Dn.BIN) in bank 1 (linear &10000 on), the
; map (N86Mn.BIN) in bank 2's second block; then takes the machine over: &8000-&FFFF copied into
; place from here, &0000-&3FFF by the code's own boot2 (it is at &8000 or above).
; Needs 576K (banks 0-2 of a 512K expansion), or more.
; (c) 2026 Cyborg Unicorn Pty Ltd
            org     #2000
boot:
            ld      hl, b_title
            call    prs
            ; the expansion banks there? (bank 2's first block: written, read back)
            ld      bc, #7FD4
            out     (c), c
            ld      a, #A5
            ld      (#4000), a
            ld      bc, #7FC0
            out     (c), c
            ld      a, #5A
            ld      (#4000), a
            ld      bc, #7FD4
            out     (c), c
            ld      a, (#4000)
            ld      bc, #7FC0
            out     (c), c
            cp      #A5
            jr      z, b_ram
            ld      hl, b_noram
            jp      prs
b_ram:
            ; the code's pieces -> bank 0 (piece k: block k / 2, at (k and 1) x &2000)
            ld      hl, b_cp
b_c:
            ld      a, (hl)
            cp      #FF
            jr      z, b_cdone
            ld      (piece), a
            inc     hl
            push    hl
            add     a, '0'
            ld      (b_cn + 4), a
            ld      hl, b_cn
            call    load
            pop     hl
            ret     nc
            push    hl
            ld      a, (piece)
            call    put8k_c4
            pop     hl
            jr      b_c
b_cdone:
            ; bank 1 and bank 2's first two blocks cleared (the segment, the scratch block, the map)
            ld      c, #CC
b_z:
            push    bc
            ld      b, #7F
            di
            out     (c), c
            ld      hl, #4000
            ld      de, #4001
            ld      bc, #3FFF
            ld      (hl), 0
            ldir
            ld      bc, #7FC0
            out     (c), c
            ei
            pop     bc
            inc     c
            ld      a, c
            cp      #D0
            jr      nz, b_z1
            ld      c, #D4
b_z1:
            cp      #D6
            jr      c, b_z
            ; the segment's pieces: N86Dn -> bank 1 (C = &CC + n / 2)
            xor     a
b_d:
            ld      (piece), a
            call    clr8k
            ld      a, (piece)
            add     a, '0'
            ld      (b_dn + 4), a
            ld      hl, b_dn
            call    load
            ret     nc
            ld      a, (piece)
            ld      b, #CC
            call    put8k
            ld      a, (piece)
            inc     a
            cp      DPIECES
            jr      c, b_d
            ; the map's pieces: N86Mn -> bank 2's second block (&D5)
            xor     a
b_m:
            ld      (piece), a
            call    clr8k
            ld      a, (piece)
            add     a, '0'
            ld      (b_mn + 4), a
            ld      hl, b_mn
            call    load
            ret     nc
            ld      a, (piece)
            ld      b, #D5
            call    put8k
            ld      a, (piece)
            inc     a
            cp      MPIECES
            jr      c, b_m
            ; (the SMC build) its byte map's pieces: N86Sn -> bank 3 (&DC + n / 2)
            if      SPIECES > 0
            xor     a
b_s:
            ld      (piece), a
            call    clr8k
            ld      a, (piece)
            add     a, '0'
            ld      (b_sn + 4), a
            ld      hl, b_sn
            call    load
            ret     nc
            ld      a, (piece)
            ld      b, #DC
            call    put8k
            ld      a, (piece)
            inc     a
            cp      SPIECES
            jr      c, b_s
            endif
            ; the machine taken over: no firmware from here
            di
            ld      bc, #7F10       ; (everything black meanwhile)
            out     (c), c
            ld      c, #54
            out     (c), c
            ld      a, 0
b_ink:
            ld      b, #7F
            ld      c, a
            out     (c), c
            ld      c, #54
            out     (c), c
            inc     a
            cp      16
            jr      c, b_ink
            ld      bc, #7FC6       ; bank 0's block 2 -> &8000
            out     (c), c
            ld      hl, #4000
            ld      de, #8000
            ld      bc, #4000
            ldir
            ld      bc, #7FC7       ; block 3 -> &C000
            out     (c), c
            ld      hl, #4000
            ld      de, #C000
            ld      bc, #4000
            ldir
            ld      bc, #7FC4       ; block 0 in the window: boot2 copies it to &0000
            out     (c), c
            jp      BOOT2
; piece A (8K at &8000) to bank 0: block A / 2 (C4 + it), at (A and 1) x &2000
put8k_c4:
            ld      b, #C4
            srl     a
            push    af
            add     a, b
            ld      c, a
            pop     af
            ld      a, (piece)
            jr      put8k_2
; piece A (8K at &8000) to the block B + A / 2, at (A and 1) x &2000
put8k:
            ld      c, a
            srl     c
            ld      a, c
            add     a, b
            ld      c, a
            ld      a, (piece)
put8k_2:
            and     1
            add     a, a
            add     a, a
            add     a, a
            add     a, a
            add     a, a
            add     a, #40
            ld      d, a
            ld      e, 0
            ld      b, #7F
            di
            out     (c), c
            ld      hl, #8000
            ld      bc, #2000
            ldir
            ld      bc, #7FC0
            out     (c), c
            ei
            ret
clr8k:
            ld      hl, #8000
            ld      de, #8001
            ld      bc, #1FFF
            ld      (hl), 0
            ldir
            ret
; a file (its name at HL, 12 characters) to &8000
load:
            ld      b, 12
            ld      de, #A000 - #800
            call    #BC77           ; CAS IN OPEN
            ret     nc
            ld      hl, #8000
            call    #BC83           ; CAS IN DIRECT
            push    af
            call    #BC7A           ; CAS IN CLOSE
            pop     af
            ret
prs:
            ld      a, (hl)
            or      a
            ret     z
            call    #BB5A
            inc     hl
            jr      prs
piece:      db      0
b_cp:       db      0, 1, 4, 5, 6, 7, #FF
b_cn:       db      "N86C0.BIN   "
b_dn:       db      "N86D0.BIN   "
b_mn:       db      "N86M0.BIN   "
b_sn:       db      "N86S0.BIN   "
b_title:    db      "NATIVE86 - 8086 code native on the Z80", 13, 10, 0
b_noram:    db      "Needs 576K (a 512K expansion)", 13, 10, 0
