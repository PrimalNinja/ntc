; src/n86nex.asm - NATIVE86 on the ZX Spectrum Next: the NEX's loader (bank 5, &6000). 28MHz, the
; ULA screen cleared (white on black), the code bank's pages (32-39) put in slots 0-2 and 4-7,
; then the code bank's nboot (it maps slot 3, where this runs, and starts).
; (c) 2026 Cyborg Unicorn Pty Ltd
            org     #6000
            di
            ld      bc, #243B
            ld      a, 7
            out     (c), a
            inc     b
            ld      a, 3
            out     (c), a          ; 28MHz
            xor     a
            out     (#FE), a
            ld      hl, #4000
            ld      de, #4001
            ld      bc, #1800
            ld      (hl), 0
            ldir
            ld      (hl), #47
            ld      bc, #02FF
            ldir
            ld      hl, maps
mp_l:
            ld      a, (hl)
            or      a
            jr      z, mp_go
            inc     hl
            ld      bc, #243B
            out     (c), a
            inc     b
            ld      a, (hl)
            inc     hl
            out     (c), a
            jr      mp_l
mp_go:
            jp      NBOOT
maps:       db      #50, 32, #51, 33, #52, 34, #54, 36, #55, 37, #56, 38, #57, 39, 0
