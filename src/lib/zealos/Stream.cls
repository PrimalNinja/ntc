' Stream - music streamed from a file to the Zeal 8-bit Video Board's sample voice: as long as
' the disk holds. NTC platform class: Zeal 8-bit OS (the Zeal 8-bit Computer).
' © 2026 Cyborg Unicorn Pty Ltd - MIT License
'
'   If Stream.Open("GAME1.MUS") = 0 Then ...    ' the file: 8-bit unsigned samples
'   Stream.Fill                                 ' once a frame (and around long jobs)
'   Stream.Close
'
' The file's samples are played at 44091 / (rate + 1) a second: Stream.Rate 0-7 before Open
' (44091, 22045, 14697, 11022 - the start's -, 8818, 7348, 6298, 5511). Make the file for the
' rate, as:  ffmpeg -i TRACK.mp3 -ac 1 -ar 11022 -f u8 GAME1.MUS
' Fill reads the file 512 bytes at a time (the OS's read) and tops up the board's 256 samples
' to come; at the file's end it goes on from the start (the music loops) - or, after
' Stream.Once 1, the file is closed there (a spoken line). The board's 256
' samples are 23 thousandths of a second at rate 3: nothing may run longer than that between
' two Fills (a program that takes two frames a turn uses rate 6 or 7: 40 and 46 thousandths).
' The file is found as Loader's: in the OS's current folder, or by a full path. The Pcm class
' uses the same voice - one or the other at a time. The program's end turns the sound off (and
' the OS closes the file).
Option Explicit

Public Const OK = 0
Public Const NotFound = 1          ' the file couldn't be opened

' the samples a second: 44091 / (rate + 1), rate 0-7 (before Open)
Public Sub Rate(ByVal intRate As Integer)
#asm
            pop hl
            ld a, (hl)
            and 7
            ld (pc_rate), a
#endasm
End Sub

' Once n: 1 = the next file opened is played once - closed at its end, Playing() False from
' then (a spoken line, a jingle); 0 = round and round (the start's: music)
Public Sub Once(ByVal n As Integer)
#asm
            pop hl
            ld a, (hl)
            ld (st_once), a
#endasm
End Sub

' Open name: the music file opened and playing (0), or NotFound
Public Function Open(ByVal name As String) As Integer
#asm
            pop hl
            ld (st_nm), hl
            ld (st_sp), sp
            ld sp, (ntc_csp)
            push ix
            push iy
            call st_open
            pop iy
            pop ix
            ld sp, (st_sp)
            ex de, hl
            pop hl
            ld (hl), e
            inc hl
            ld (hl), d
#endasm
End Function

' Fill: the board's samples to come topped up from the file (on from its start at the end);
' nothing when no file is open
Public Sub Fill()
#asm
            ld (st_sp), sp
            ld sp, (ntc_csp)
            push ix
            push iy
            call st_fill
            pop iy
            pop ix
            ld sp, (st_sp)
#endasm
End Sub

' Close: the file closed (what the board already holds plays out)
Public Sub Close()
#asm
            ld (st_sp), sp
            ld sp, (ntc_csp)
            push ix
            push iy
            call st_close
            pop iy
            pop ix
            ld sp, (st_sp)
#endasm
End Sub

' Playing(): True while a file is streaming
Public Function Playing() As Integer
#asm
            ld de, 0
            ld a, (st_h)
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
