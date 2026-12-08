' Pad - SNES pads on the Zeal 8-bit Computer's user port (the SNES adapter: the PIO's port A
' - a pad's data on bits 0 and 1, the latch on bit 2, the clock on bit 3). NTC platform class:
' Zeal 8-bit OS (the Zeal 8-bit Computer). © 2026 Cyborg Unicorn Pty Ltd - MIT License
'
' Pad.Read(1) / Pad.Read(2): the buttons held now, one bit each (And them with the constants).
' Both pads are read at each call (16 clocks: about a thousandth of a second), so read once a
' frame and keep the answer. With no pad there, nothing is held: 0.
Option Explicit

Public Const B = 1
Public Const Y = 2
Public Const Select = 4
Public Const Start = 8
Public Const Up = 16
Public Const Down = 32
Public Const Left = 64
Public Const Right = 128
Public Const A = 256
Public Const X = 512
Public Const L = 1024
Public Const R = 2048

' the buttons held on pad n (1 or 2)
Public Function Read(ByVal n As Integer) As Integer
#asm
            pop hl
            ld a, (hl)
            ld (pd_n), a
            ld a, #CF               ; port A: each bit in or out by itself
            out (#D2), a
            ld a, #F3               ; the data in (and the bits not used); the latch and the clock out
            out (#D2), a
            ld a, #07               ; no interrupt from it
            out (#D2), a
            xor a
            out (#D0), a
            ld a, 4                 ; the latch up and down: the pads take their buttons
            out (#D0), a
            xor a
            out (#D0), a
            ld hl, 0                ; pad 1's bits
            ld de, 0                ; pad 2's
            ld b, 16
bit:
            in a, (#D0)             ; a button's bit: 0 = held. The first button last in
            rra
            ccf
            rr h
            rr l
            rra
            ccf
            rr d
            rr e
            ld a, 8                 ; the clock up and down: the next button
            out (#D0), a
            xor a
            out (#D0), a
            djnz bit
            ld a, (pd_n)
            cp 2
            jr nz, one
            ex de, hl
one:
            ld a, h                 ; (the 4 bits after the 12 buttons are always 1: left out)
            and #0F
            ld d, a
            ld e, l
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
            jr over
pd_n:       db 0
over:
#endasm
End Function
