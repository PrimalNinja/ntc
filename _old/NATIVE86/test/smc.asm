; test/smc.asm - self-modifying code (for the SMC build): an immediate, an opcode (to the window's
; INC / DEC, whose words are handler addresses), a short jump's target, a CALL's target, and a
; loop that bumps its own ADD's immediate
        cpu 8086
        org 100h
        mov byte [p1+1], 77h
p1:     mov al, 0
        mov [r1], al
        xor ax, ax
        xor cx, cx
        mov si, ops
        mov bx, 4
l2:     mov dl, [si]
        inc si
        mov [p2], dl
p2:     nop
        dec bx
        jnz l2
        mov [r2], ax
        mov [r3], cx
        mov byte [p3+1], t3b - (p3 + 2)
p3:     jmp short t3a
t3a:    mov al, 1
        jmp short t3e
t3b:    mov al, 2
t3e:    mov [r4], al
        mov word [p4+1], f2 - (p4 + 3)
p4:     call f1
        mov [r5], ax
        call f2
        xor ax, ax
        mov cx, 10
l5:
p5:     add ax, strict word 1
        inc word [p5+1]
        loop l5
        mov [r6], ax
        mov si, r1
        mov cx, 6
pr:     lodsw
        call phex16
        mov dl, ' '
        mov ah, 2
        int 21h
        loop pr
        call pnl
        mov ax, 4C00h
        int 21h
f1:     mov ax, 1111h
        ret
f2:     mov ax, 2222h
        ret
%include "lib.inc"
ops     db 40h, 41h, 40h, 48h
r1      dw 0
r2      dw 0
r3      dw 0
r4      dw 0
r5      dw 0
r6      dw 0
