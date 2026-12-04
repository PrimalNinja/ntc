; test/calls.asm - CALL / RET recursion (fib), RET n, a CALL through a table (FF /2), a jump table
; (FF /4), LOOP / LOOPZ / LOOPNZ / JCXZ, every Jcc taken and not, segment overrides, LES / LDS,
; string compare
        cpu 8086
        org 100h
        mov ax, 15
        call fib                 ; fib(15) = 610
        call pdec
        call pnl
        mov ax, 7
        push ax
        mov ax, 5
        push ax
        call addn                ; RET 4
        call pdec
        call pnl
        ; calls through a table
        xor bx, bx
        mov cx, 3
        xor ax, ax
ct:     call [ftab+bx]
        add bx, 2
        loop ct
        call phex16
        call pnl
        ; a jump table
        mov si, 2
        add si, si
        jmp [jtab+si]
j0:     mov ax, 1000h
        jmp jd
j1:     mov ax, 2000h
        jmp jd
j2:     mov ax, 3000h
jd:     call phex16
        call pnl
        ; every Jcc: for each of a set of flag states, a bit for taken
        mov si, fstates
        xor di, di
fsl:    lodsw
        cmp ax, 0FFFFh
        je fsd
        push ax
        popf
        call jall
        mov [res+di], bx
        add di, 2
        jmp fsl
fsd:    mov si, res
        mov cx, 8
        xor ax, ax
jsum:   add ax, [si]
        rol ax, 1
        add si, 2
        loop jsum
        call phex16
        call pnl
        ; LOOPZ / LOOPNZ / JCXZ
        mov cx, 10
        xor ax, ax
lz:     inc ax
        cmp ax, 4
        loopnz lz
        mov bx, cx
        mov cx, 10
lz2:    cmp ax, 4
        loopz lz2
        add bx, cx
        xor cx, cx
        jcxz cz
        add bx, 100h
cz:     mov ax, bx
        call phex16
        call pnl
        ; segment override, LES / LDS
        mov ax, [cs:word1]
        les bx, [farp]
        mov dx, es
        add ax, dx
        add ax, bx
        lds si, [farp]
        mov dx, ds
        add ax, dx
        push cs
        pop ds
        push cs
        pop es
        call phex16
        call pnl
        ; REPE CMPSB
        mov si, s1
        mov di, s2
        mov cx, 10
        repe cmpsb
        mov ax, cx
        call phex16
        call pnl
        mov ax, 4C00h
        int 21h
fib:    cmp ax, 2
        jb .r
        push ax
        dec ax
        call fib
        mov bx, ax
        pop ax
        push bx
        sub ax, 2
        call fib
        pop bx
        add ax, bx
.r:     ret
addn:   push bp
        mov bp, sp
        mov ax, [bp+4]
        add ax, [bp+6]
        pop bp
        ret 4
f0:     add ax, 1
        ret
f1:     add ax, 20h
        ret
f2:     add ax, 300h
        ret
jall:   xor bx, bx
        jo $+5
        or bl, 1
        jno $+5
        or bl, 2
        jb $+5
        or bl, 4
        jae $+5
        or bl, 8
        je $+5
        or bl, 10h
        jne $+5
        or bl, 20h
        jbe $+5
        or bl, 40h
        ja $+5
        or bl, 80h
        js $+5
        or bh, 1
        jns $+5
        or bh, 2
        jp $+5
        or bh, 4
        jnp $+5
        or bh, 8
        jl $+5
        or bh, 10h
        jge $+5
        or bh, 20h
        jle $+5
        or bh, 40h
        jg $+5
        or bh, 80h
        ret
ftab    dw f0, f1, f2
jtab    dw j0, j1, j2
fstates dw 0002h, 0003h, 0042h, 0082h, 0802h, 0883h, 0006h, 08C7h, 0FFFFh
res     times 8 dw 0
word1   dw 1234h
farp    dw 5678h, 1000h
s1      db 'NATIVE8086'
s2      db 'NATIVE8X86'
%include "lib.inc"
