; test/cybdos.asm - CyborgOS's N86: the DOS calls onto the BDOS. A file made by handle, 700 bytes
; written, closed; opened, its size found (42h), read back and checked, a read past its end;
; renamed (56h), the old name gone; a line typed (0Ah) and one read from handle 0 (3Fh); the
; file deleted. Each step prints its name and OK or its error. tools/testcyb.sh wants this text.
; (c) 2026 Cyborg Unicorn Pty Ltd
        cpu 8086
        org 100h
start:
        mov dx, m_make
        call say
        mov ah, 3Ch
        xor cx, cx
        mov dx, name1
        int 21h
        jc bad
        mov [h], ax
        ; 700 bytes: i * 7 + 1
        mov di, buf
        mov cx, 700
        xor bx, bx
fill:   mov al, bl
        mov ah, 7
        mul ah
        inc al
        stosb
        inc bx
        loop fill
        mov ah, 40h
        mov bx, [h]
        mov cx, 700
        mov dx, buf
        int 21h
        jc bad
        cmp ax, 700
        jne bad
        mov ah, 3Eh
        mov bx, [h]
        int 21h
        jc bad
        call ok
        mov dx, m_open
        call say
        mov ax, 3D00h
        mov dx, name1
        int 21h
        jc bad
        mov [h], ax
        mov ax, 4202h
        mov bx, [h]
        xor cx, cx
        xor dx, dx
        int 21h
        jc bad
        cmp ax, 700
        jne bad
        mov ax, 4200h
        mov bx, [h]
        xor cx, cx
        xor dx, dx
        int 21h
        call ok
        mov dx, m_read
        call say
        mov di, buf2
        mov cx, 800
        xor al, al
        rep stosb
        mov ah, 3Fh
        mov bx, [h]
        mov cx, 800
        mov dx, buf2
        int 21h
        jc bad
        cmp ax, 700
        jne bad
        mov si, buf
        mov di, buf2
        mov cx, 700
        repe cmpsb
        jne bad
        mov ah, 3Fh             ; at its end: 0 bytes
        mov bx, [h]
        mov cx, 10
        mov dx, buf2
        int 21h
        jc bad
        or ax, ax
        jnz bad
        mov ah, 3Eh
        mov bx, [h]
        int 21h
        call ok
        mov dx, m_ren
        call say
        mov ah, 56h
        mov dx, name1
        mov di, name2
        int 21h
        jc bad
        mov ax, 3D00h
        mov dx, name1
        int 21h
        jnc bad
        cmp ax, 2
        jne bad
        call ok
        mov dx, m_line
        call say
        mov byte [lbuf], 20
        mov ah, 0Ah
        mov dx, lbuf
        int 21h
        mov ah, 2
        mov dl, 10
        int 21h
        mov bl, [lbuf + 1]
        xor bh, bh
        mov byte [lbuf + 2 + bx], '$'
        mov dx, lbuf + 2
        call say
        mov dx, m_nl
        call say
        mov ah, 3Fh
        xor bx, bx
        mov cx, 40
        mov dx, buf2
        int 21h
        jc bad
        mov cx, ax
        mov ah, 40h
        mov bx, 1
        mov dx, buf2
        int 21h
        mov dx, m_del
        call say
        mov ah, 41h
        mov dx, name2
        int 21h
        jc bad
        mov ah, 41h
        mov dx, name2
        int 21h
        jnc bad
        call ok
        mov ax, 4C00h
        int 21h
bad:    push ax
        mov dx, m_bad
        call say
        pop ax
        add al, '0'
        mov dl, al
        mov ah, 2
        int 21h
        mov ax, 4C01h
        int 21h
ok:     mov dx, m_ok
say:    mov ah, 9
        int 21h
        ret
h:      dw 0
name1:  db 'cybtest.tmp', 0
name2:  db 'CYBTEST.NEW', 0
m_make: db 'make and write: $'
m_open: db 'open and size: $'
m_read: db 'read back: $'
m_ren:  db 'rename: $'
m_line: db 'a line: $'
m_del:  db 'delete: $'
m_ok:   db 'OK', 13, 10, '$'
m_nl:   db 13, 10, '$'
m_bad:  db 'FAILED $'
lbuf:   times 24 db 0
buf:    times 700 db 0
buf2:   times 800 db 0
