; test/hello.asm - prints a line with DOS's AH=09, then exits
        cpu 8086
        org 100h
        mov dx, msg
        mov ah, 9
        int 21h
        mov ax, 4C00h
        int 21h
msg     db 'Hello from an 8086 .COM, run natively on the Z80!', 13, 10, '$'
