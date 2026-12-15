; SC-3000 / SG-1000 cartridge at #0000 (a RAM cartridge at #8000 for the program)
            org #0000
            di
            im 1
            ld sp, #C7F0          ; the machine's own 2K at #C000 for the start
            ld hl, prog
            ld de, #8000
            ld bc, prog_end - prog
            ldir
            jp #8000
            ds #38 - $, 0
            ei                    ; (IM 1: an interrupt that gets in just returns)
            reti
            ds #66 - $, 0
            retn                  ; (the pause button's NMI)
prog:       incbin "CUBESC30.BIN"
prog_end:
            ds (($ + #1FFF) & #E000) - $, #FF        ; to a whole 8K
