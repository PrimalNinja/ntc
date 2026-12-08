' Pcm - the Zeal 8-bit Video Board's sample voice: recorded sound played from memory. NTC
' platform class: Zeal 8-bit OS (the Zeal 8-bit Computer). © 2026 Cyborg Unicorn Pty Ltd - MIT License
'
' The samples are bytes, 8 bits unsigned (128 is silence), played at 44091 / (rate + 1) a
' second: Pcm.Rate 0-7 is 44091, 22045, 14697, 11022 (the start's), 8818, 7348, 6298, 5511.
'   Pcm.Play addr, length    a sample from memory (anywhere: main memory, the Memory class's
'                            window with its page in), from its start
'   Pcm.Update               once a frame: more of it to the board
'   Pcm.Busy()               True until all of it has gone to the board
'   Pcm.Quiet                the sample stopped
' The board holds 256 samples to come: at rate 3 that is 23 thousandths of a second, so
' Pcm.Update must come at least that often (every frame, 60 a second, does; a program that
' takes two frames a turn uses rate 6 or 7, or calls it twice a turn). The Stream class plays a
' file the same way - one or the other at a time.
' The program's end turns the sound off.
Option Explicit

' the samples a second: 44091 / (rate + 1), rate 0-7
Public Sub Rate(ByVal intRate As Integer)
#asm
            pop hl
            ld a, (hl)
            and 7
            ld (pc_rate), a
#endasm
End Sub

' a sample from memory, from its start
Public Sub Play(ByVal addr As Integer, ByVal length As Integer)
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (pc_ptr), de
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ld (pc_left), de
            ld (pc_sp), sp
            ld sp, (ntc_csp)
            call pc_update
            ld sp, (pc_sp)
#endasm
End Sub

' once a frame: more of the sample to the board
Public Sub Update()
#asm
            ld (pc_sp), sp
            ld sp, (ntc_csp)
            call pc_update
            ld sp, (pc_sp)
#endasm
End Sub

' True until all of the sample has gone to the board
Public Function Busy() As Integer
#asm
            ld hl, (pc_left)
            ld a, h
            or l
            ld de, 0
            jr z, no
            dec de
no:
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' the sample stopped (what the board already holds plays out: 256 samples at most)
Public Sub Quiet()
#asm
            ld hl, 0
            ld (pc_left), hl
#endasm
End Sub
