; test/sieve.asm - the BYTE sieve (8190 flags), 3 passes; prints the primes found (1899)
        cpu 8086
        org 100h
        mov bp, 3
again:  mov di, flags
        mov cx, 8191
        mov al, 1
        rep stosb
        xor dx, dx               ; count
        xor si, si               ; i
nexti:  cmp byte [flags+si], 0
        je skip
        mov ax, si
        add ax, ax
        add ax, 3                ; prime = i + i + 3
        mov bx, si
        add bx, ax               ; k = i + prime
kill:   cmp bx, 8190
        ja killed
        mov byte [flags+bx], 0
        add bx, ax
        jmp kill
killed: inc dx
skip:   inc si
        cmp si, 8190
        jbe nexti
        dec bp
        jnz again
        mov ax, dx
        call pdec
        mov dx, msg
        call pstr
        mov ax, 4C00h
        int 21h
msg     db ' primes', 13, 10, '$'
%include "lib.inc"
flags   times 8192 db 0
