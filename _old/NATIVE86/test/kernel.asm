; test/kernel.asm - the proof kernel: a 4K buffer filled from an LCG, then a Fletcher-style
; checksum over it 4 times (the byte loop: LODSB, two ADDs, LOOP), a REP MOVSW copy and a
; REP SCASB search; the sums printed
        cpu 8086
        org 100h
        cld
        mov di, buf
        mov cx, 4096
        mov ax, 7
fill:   mov bx, ax
        add ax, ax
        add ax, ax
        add ax, bx
        add ax, 3                ; ax = ax * 5 + 3
        mov [di], ah
        inc di
        loop fill
        xor bx, bx               ; sum1
        xor dx, dx               ; sum2
        mov bp, 4
pass:   mov si, buf
        mov cx, 4096
        xor ah, ah
byte1:  lodsb
        add bx, ax
        add dx, bx
        loop byte1
        dec bp
        jnz pass
        push dx
        mov ax, bx
        call phex16
        mov dl, ' '
        mov ah, 2
        int 21h
        pop ax
        call phex16
        call pnl
        ; REP MOVSW 2K words, then REP SCASB for a byte
        mov si, buf
        mov di, buf2
        mov cx, 2048
        rep movsw
        mov di, buf2
        mov cx, 4096
        mov al, [buf+3000]
        repne scasb
        mov ax, di
        sub ax, buf2
        call phex16
        call pnl
        mov ax, 4C00h
        int 21h
%include "lib.inc"
        align 2
buf     times 4096 db 0
buf2    times 4096 db 0
