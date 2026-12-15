; MSX cartridge: "AB", the start; copies the program to RAM at its org and runs it
            org #4000
            db "AB"
            dw start, 0, 0, 0, 0, 0, 0
start:      di
            ld hl, prog
            ld de, #c000
            ld bc, prog_end - prog
            ldir
            jp #c000
prog:       incbin "CUBEMSXV.BIN"
prog_end:
            ds (($ + #3FFF) & #C000) - $, #FF        ; to a whole 16K
