; test/far.asm - a 14K .COM: code at both ends of it, data between (CyborgOS's N86.CYB: the image
; is the .COM doubled, so this is 28K of image and 14K of program in the slot's one 64K)
; (c) 2026 Cyborg Unicorn Pty Ltd
        org     0x100
        mov     dx, msg1
        mov     ah, 9
        int     0x21
        call    far_sub
        mov     bx, [count]
        cmp     bx, 500
        jne     bad
        jmp     far_end
bad:    mov     dx, msgbad
        mov     ah, 9
        int     0x21
        mov     ax, 0x4C01
        int     0x21
msg1:   db      "near code", 13, 10, "$"
msgbad: db      "wrong count", 13, 10, "$"
count:  dw      0
        times   13800 - ($ - $$) db 0x90
far_sub:
        mov     cx, 500
fs_1:   inc     word [count]
        loop    fs_1
        ret
far_end:
        mov     dx, msg2
        mov     ah, 9
        int     0x21
        mov     ax, 0x4C00
        int     0x21
msg2:   db      "far code, 14K .COM: OK", 13, 10, "$"
