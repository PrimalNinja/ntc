; test/arith.asm - the ALU, shifts, MUL/DIV, BCD, flags, over pseudo-random operands: each op's
; result and its defined flags summed into a table, the table's checksum printed
        cpu 8086
        org 100h
        cld
        mov word [seed], 1234h
        mov cx, 300
outer:  push cx
        call rnd
        mov [x], ax
        call rnd
        mov [y], ax
        mov si, 0               ; the table slot
        ; ---- 16-bit ALU, reg,reg ----
        mov ax, [x]
        mov bx, [y]
        add ax, bx
        call rec16
        mov ax, [x]
        or ax, bx
        call rec16
        mov ax, [x]
        stc
        adc ax, bx
        call rec16
        mov ax, [x]
        clc
        sbb ax, bx
        call rec16
        mov ax, [x]
        stc
        sbb ax, bx
        call rec16
        mov ax, [x]
        and ax, bx
        call rec16
        mov ax, [x]
        sub ax, bx
        call rec16
        mov ax, [x]
        xor ax, bx
        call rec16
        mov ax, [x]
        cmp ax, bx
        call rec16
        mov ax, [x]
        test ax, bx
        call rec16
        ; ---- 8-bit ALU, mem and imm forms ----
        mov al, [x]
        add al, [y]
        call rec16
        mov al, [x]
        sub al, [y+1]
        call rec16
        mov al, [x+1]
        adc al, 7Fh
        call rec16
        mov byte [z], 0
        mov al, [y]
        xor [z], al
        mov ax, [z]
        call rec16
        mov al, [x]
        cmp al, 80h
        call rec16
        mov ah, [y]
        sbb ah, [x+1]
        call rec16
        ; ---- 16-bit with memory destination and group 1 ----
        mov ax, [x]
        mov [z], ax
        add word [z], 1234h
        mov ax, [z]
        call rec16
        sub word [z], byte -5
        mov ax, [z]
        call rec16
        mov ax, [y]
        and [z], ax
        mov ax, [z]
        call rec16
        or word [z], 8001h
        mov ax, [z]
        call rec16
        cmp word [z], 7FFFh
        call rec16
        ; ---- INC / DEC / NEG / NOT ----
        mov ax, [x]
        stc
        inc ax
        call rec16
        clc
        dec ax
        call rec16
        mov ax, [y]
        neg ax
        call rec16
        not ax
        call rec16
        mov al, [x]
        inc al
        call rec16
        dec byte [x+1]
        mov ax, [x]
        call rec16
        neg byte [x+1]
        mov ax, [x]
        call rec16
        ; ---- shifts / rotates: by 1, by CL ----
        mov ax, [x]
        shl ax, 1
        call rec16
        shr ax, 1
        call rec16
        sar ax, 1
        call rec16
        rol ax, 1
        call rec16
        ror ax, 1
        call rec16
        rcl ax, 1
        call rec16
        rcr ax, 1
        call rec16
        mov cl, [y]
        and cl, 15
        mov ax, [x]
        shl ax, cl
        call recnoof
        mov ax, [x]
        shr ax, cl
        call recnoof
        mov ax, [x]
        sar ax, cl
        call recnoof
        mov ax, [x]
        rol ax, cl
        call recnoof
        mov ax, [x]
        rcr ax, cl
        call recnoof
        mov cl, [y+1]
        and cl, 7
        mov al, [x]
        shl al, cl
        call recnoof
        mov al, [x]
        ror al, cl
        call recnoof
        mov al, [x]
        sar al, 1
        call rec16
        mov al, [x]
        rcl byte [x], 1
        mov ax, [x]
        call rec16
        ; ---- MUL / IMUL / DIV / IDIV ----
        mov ax, [x]
        mul word [y]
        call recmul
        mov ax, dx
        call recmul
        mov ax, [x]
        imul word [y]
        call recmul
        mov ax, dx
        call recmul
        mov al, [x]
        mul byte [y]
        call recmul
        mov al, [x]
        imul byte [y+1]
        call recmul
        mov ax, [x]
        xor dx, dx
        mov bx, [y]
        or bx, 1
        div bx
        call recnf
        mov ax, dx
        call recnf
        mov ax, [x]
        cwd
        mov bx, [y]
        or bx, 0101h
        idiv bx
        call recnf
        mov ax, dx
        call recnf
        mov ax, [x]
        and ax, 7FFFh
        mov bl, [y]
        or bl, 80h
        div bl
        call recnf
        mov ax, [x]
        and ax, 0FFFh
        test byte [y+1], 1
        jz .pos
        neg ax
.pos:   mov bl, [y]
        and bl, 3Fh
        or bl, 40h
        idiv bl
        call recnf
        ; ---- CBW CWD XCHG LEA XLAT ----
        mov ax, [x]
        cbw
        call recnf
        mov ax, [y]
        cwd
        mov ax, dx
        call recnf
        mov ax, [x]
        mov bx, [y]
        xchg ax, bx
        call recnf
        xchg [z], bx
        mov ax, [z]
        call recnf
        mov bx, [x]
        lea ax, [bx+si+12h]
        call recnf
        mov bx, xtab
        mov al, [x]
        and al, 7
        xlatb
        call recnf
        ; ---- BCD ----
        mov al, [x]
        and al, 99h
        add al, 38h
        daa
        call recbcd
        mov al, [x]
        and al, 99h
        sub al, 19h
        das
        call recbcd
        mov ax, [x]
        and ax, 0F0Fh
        add al, 9
        aaa
        call recnf
        mov ax, [y]
        and al, 7Fh
        aam
        call recnf
        aad
        call recnf
        ; ---- flags words ----
        mov ax, [x]
        and ax, 0FFD5h
        mov ah, al
        sahf
        lahf
        and ah, 0D5h
        call recnf
        mov ax, [y]
        and ax, 08D5h
        push ax
        popf
        pushf
        pop ax
        and ax, 0CD5h
        call recnf
        pop cx
        dec cx
        jz done
        jmp outer
done:
        ; the table's checksum
        mov si, table
        mov cx, 128
        xor bx, bx
        xor dx, dx
ck:     lodsw
        add bx, ax
        adc dx, 0
        rol dx, 1
        xor dx, bx
        loop ck
        mov dx, m1
        call pstr
        mov ax, bx
        call phex16
        mov al, ' '
        mov dl, al
        mov ah, 2
        int 21h
        mov ax, dx
        mov ax, [table]
        call phex16
        call pnl
        mov ax, 4C00h
        int 21h

; the result AX and the flags CF PF ZF SF OF into slot SI
rec16:  pushf
        push bx
        pushf
        pop bx
        and bx, 08C5h
        jmp rec
recnoof:                         ; (OF left out: a count over 1)
        pushf
        push bx
        pushf
        pop bx
        and bx, 00C5h
        jmp rec
recmul:                          ; (MUL / IMUL: CF and OF only)
        pushf
        push bx
        pushf
        pop bx
        and bx, 0801h
        jmp rec
recbcd:                          ; (DAA / DAS: CF, ZF, SF, PF)
        pushf
        push bx
        pushf
        pop bx
        and bx, 00C5h
        jmp rec
recnf:                           ; (no flags)
        pushf
        push bx
        xor bx, bx
rec:    add bx, ax
        add [table+si], bx
        rol word [table+si], 1
        add si, 2
        and si, 0FFh
        pop bx
        popf
        ret

rnd:    mov ax, [seed]           ; a 16-bit LCG
        mov dx, 25173
        mul dx
        add ax, 13849
        mov [seed], ax
        ret

m1      db 'arith checksum: $'
xtab    db 3, 1, 4, 1, 5, 9, 2, 6
seed    dw 0
x       dw 0
y       dw 0
z       dw 0
        align 2
table   times 128 dw 0
%include "lib.inc"
