' Psg - the Zeal 8-bit Video Board's four voices as sound effects that move on a frame at a time.
' NTC platform class: Zeal 8-bit OS (the Zeal 8-bit Computer). © 2026 Cyborg Unicorn Pty Ltd - MIT License
'
' Psg.Play voice, freq, slide, volume, frames: voice 0-3. freq is the note: Hz * 65536 / 44091
' (about Hz * 1.4864: middle C, 261.6 Hz, is 389); slide is added to it every frame. Volume 0-15
' (15 the loudest) fades to nothing over frames (0: held until Psg.Stop). The board has four
' loudnesses (a quarter, half, three quarters, full): 1-7, 8-11, 12-15 are the last three, and a
' fade goes down through them. Call Psg.Update once a frame.
' Psg.Wave sets a voice's sound (it stays): Square (with its duty: 0-7 eighths high; 4 is the
' usual half), Triangle, Sawtooth, Noise (the note doesn't matter). Psg.Voice sets a voice
' directly (no fade, no slide) for a program that moves its sounds on itself.
' The program's end turns the sound off.
Option Explicit

Public Const Square = 0
Public Const Triangle = 1
Public Const Sawtooth = 2
Public Const Noise = 3
Public Const Left = 1
Public Const Right = 2
Public Const Both = 3

' a sound on a voice
Public Sub Play(ByVal voice As Integer, ByVal freq As Integer, ByVal slide As Integer, ByVal volume As Integer, ByVal frames As Integer)
#asm
            ld de, ps_a
            ld b, 5
args:
            pop hl
            ldi
            ldi
            inc bc
            inc bc
            djnz args
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_play
            ld sp, (ps_sp)
#endasm
End Sub

' a voice's sound: Square (duty 0-7), Triangle, Sawtooth or Noise
Public Sub Wave(ByVal voice As Integer, ByVal kind As Integer, ByVal duty As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (ps_a), a
            pop hl
            ld a, (hl)
            and 3
            ld c, a
            pop hl
            ld a, (hl)
            and 7
            rrca
            rrca
            rrca
            or c
            ld (ps_b), a
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_bank
            ld a, (ps_a)
            call ps_adr
            ld a, c
            out (#AF), a
            ld a, (ps_b)
            out (#A2), a
            xor a
            out (#8E), a
            ld sp, (ps_sp)
#endasm
End Sub

' a voice set as it is: its note, and its loudness 0 (off) to 4 (full). No fade, no slide
Public Sub Voice(ByVal voice As Integer, ByVal freq As Integer, ByVal level As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (ps_a), a
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (ps_b), de
            pop hl
            ld a, (hl)
            ld (ps_c), a
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_bank
            ld a, (ps_a)
            call ps_adr
            ld a, c
            out (#AF), a
            ld de, 9
            add hl, de
            ld (hl), 0              ; (Psg.Update leaves it alone)
            ld hl, (ps_b)
            ld a, l
            out (#A0), a
            ld a, h
            out (#A1), a
            ld a, (ps_c)
            or a
            jr z, off
            dec a
            and 3
            jr set
off:
            ld a, #80
set:
            out (#A3), a
            xor a
            out (#8E), a
            ld sp, (ps_sp)
#endasm
End Sub

' where a voice is heard: Left, Right or Both
Public Sub Pan(ByVal voice As Integer, ByVal side As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (ps_a), a
            pop hl
            ld a, (hl)
            ld (ps_b), a
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_bank
            ld a, (ps_a)
            call ps_adr             ; C = the voice's bit
            ld a, c
            cpl
            ld b, a
            in a, (#AB)
            and b
            ld e, a
            ld a, (ps_b)
            rrca
            jr nc, noleft
            ld a, e
            or c
            ld e, a
noleft:
            ld a, e
            out (#AB), a
            in a, (#AC)
            and b
            ld e, a
            ld a, (ps_b)
            and 2
            jr z, noright
            ld a, e
            or c
            ld e, a
noright:
            ld a, e
            out (#AC), a
            xor a
            out (#8E), a
            ld sp, (ps_sp)
#endasm
End Sub

' the loudness of everything, each side: 0 (off) to 4 (full)
Public Sub Volume(ByVal intLeft As Integer, ByVal intRight As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (ps_a), a
            pop hl
            ld a, (hl)
            ld (ps_b), a
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_bank
            ld c, 0
            ld a, (ps_a)
            or a
            jr nz, lon
            set 6, c
            inc a
lon:
            dec a
            and 3
            or c
            ld c, a
            ld a, (ps_b)
            or a
            jr nz, ron
            set 7, c
            inc a
ron:
            dec a
            and 3
            rlca
            rlca
            or c
            out (#AE), a
            xor a
            out (#8E), a
            ld sp, (ps_sp)
#endasm
End Sub

' a voice off
Public Sub Stop(ByVal voice As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_stop
            ld sp, (ps_sp)
#endasm
End Sub

' every voice off
Public Sub Quiet()
#asm
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            xor a
            call ps_stop
            ld a, 1
            call ps_stop
            ld a, 2
            call ps_stop
            ld a, 3
            call ps_stop
            ld sp, (ps_sp)
#endasm
End Sub

' True while a voice's Play is sounding
Public Function Busy(ByVal voice As Integer) As Integer
#asm
            pop hl
            ld a, (hl)
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_adr
            ld sp, (ps_sp)
            ld de, 9
            add hl, de
            ld a, (hl)
            ld de, 0
            or a
            jr z, no
            dec de
no:
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' once a frame: every playing voice moved on
Public Sub Update()
#asm
            ld (ps_sp), sp
            ld sp, (ntc_csp)
            call ps_update
            ld sp, (ps_sp)
#endasm
End Sub
