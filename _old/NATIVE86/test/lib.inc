; test/lib.inc - printing for the tests (DOS AH=02 / 09)
phex16:                 ; AX in hex
        push ax
        mov al, ah
        call phex8
        pop ax
phex8:                  ; AL in hex
        push ax
        shr al, 1
        shr al, 1
        shr al, 1
        shr al, 1
        call phex4
        pop ax
phex4:
        push ax
        push dx
        and al, 0Fh
        add al, '0'
        cmp al, '9' + 1
        jb .d
        add al, 7
.d:     mov dl, al
        mov ah, 2
        int 21h
        pop dx
        pop ax
        ret
pstr:                   ; DX: a $ string
        push ax
        mov ah, 9
        int 21h
        pop ax
        ret
pnl:
        push ax
        push dx
        mov dl, 13
        mov ah, 2
        int 21h
        mov dl, 10
        int 21h
        pop dx
        pop ax
        ret
pdec:                   ; AX in decimal
        push ax
        push bx
        push cx
        push dx
        mov bx, 10
        xor cx, cx
.l:     xor dx, dx
        div bx
        push dx
        inc cx
        or ax, ax
        jnz .l
.p:     pop dx
        add dl, '0'
        mov ah, 2
        int 21h
        loop .p
        pop dx
        pop cx
        pop bx
        pop ax
        ret
