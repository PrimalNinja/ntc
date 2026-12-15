' MusicDisc - music streamed from a music disc. NTC platform class: Commodore Amiga 500
'
' A music disc is a track disc (test/amimusic.js makes them): a header on track 0 (the set's mark,
' the disc's number, its songs: their numbers, Paula's period, their tracks), then the songs'
' samples track after track. The class finds a music disc of the set in any drive (one put in at
' any time is noticed) and plays the song asked for from it while the program runs:
'   - the disc DMA reads a track (one head step a frame to get there), the blitter decodes its 11
'     sectors (MFM) straight into a ring of 8 track-sized slots in chip RAM;
'   - Paula's channels 0 and 1 (left and right) play the ring slot by slot: its audio interrupt
'     (level 4) gives it the next slot as each one starts (silence while the next isn't read yet);
'   - with memory to spare (Memory.AllocAny: the song whole), each track read is kept as well:
'     after its first time round a song plays from memory and the drive's motor stops.
' Update once a frame does it all a step at a time (nothing waits). The game's own discs are not
' read while it runs: a one drive game loads first, then wants the music disc put in.
'   MusicDisc.Init "GAME"        the set (its name: the music discs made with --set=GAME)
'   MusicDisc.Play 2             song 2: now if the disc in a drive has it, else when one does;
'                                a song asked for that no disc has leaves the one playing on
'   MusicDisc.Update             once a frame
'   MusicDisc.Has(2)             1 when the disc in the drive (or memory) has song 2
'   MusicDisc.Playing()          the song playing, -1 none
'   MusicDisc.Stop / Volume v (0-64) / Drive() (the drive the music disc is in, -1 none)
' (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
Option Explicit

Private ring As Long, raw As Long, sil As Long, hdr As Long
Private mk As Integer, ndrv As Integer, drv As Integer, pd As Integer, st As Integer, tmr As Integer, tries As Integer
Private cyl(3) As Integer, dsk(3) As Integer, sel As Integer
Private sn(7) As Integer, sper(7) As Integer, sfirst(7) As Integer, sntr(7) As Integer, svol(7) As Integer, sloop(7) As Integer, slast(7) As Integer, nsong As Integer
Private want As Integer, cur As Integer, ci As Integer, nxt As Integer, tgt As Integer, purp As Integer, wslot As Integer, mvol As Integer
Private sst(7) As Integer, sln(7) As Integer, latched As Integer, plays As Integer, expect As Integer
Private cptr(7) As Long, ckey(7) As Integer, cfill(7) As Integer, ncache As Integer, cc As Integer
Private idle As Integer, motor As Integer, secs(10) As Long, cv As Integer
Private cper(7) As Integer, cntr(7) As Integer, cvol(7) As Integer, clast(7) As Integer, cloop(7) As Integer

' ---------------------------------------------------------------- the set
' Mark(name): the set's mark (amimusic.js's: each letter, the hash x 31 + its code, 16 bits; 0 is 1)
Public Function Mark(ByVal s As String) As Integer
    Dim lngH As Long, intI As Integer
    lngH = 0
    For intI = 1 To Len(s)
        lngH = (lngH * 31 + Asc(UCase$(Mid$(s, intI, 1)))) And 65535
    Next intI
    If lngH = 0 Then lngH = 1
    If lngH > 32767 Then lngH = lngH - 65536
    Mark = lngH
End Function

Public Sub Init(ByVal s As String)
    Dim intI As Integer
    mk = Mark(s)
    ring = Memory.Alloc(45056)
    raw = Memory.Alloc(12800 + 16)
    sil = Memory.Alloc(1024)
    hdr = Memory.AllocAny(512)
    ndrv = Loader.Drives()
    For intI = 0 To 3
        cyl(intI) = -1 : dsk(intI) = 0      ' 0: to be looked at, 1 the set's music disc, 2 another, 3 none
    Next intI
    For intI = 0 To 7
        sst(intI) = 0 : cptr(intI) = 0 : ckey(intI) = -1
    Next intI
    drv = -1 : pd = 0 : st = 0 : tmr = 0 : want = -1 : cur = -1 : nsong = 0 : mvol = 64
    ncache = 0 : cc = 0 : idle = 0 : motor = 0
    If ring = 0 Or raw = 0 Or sil = 0 Or hdr = 0 Then ring = 0 : Exit Sub
    Zero sil, 1024
    PaulaInit
End Sub

' ---------------------------------------------------------------- what the program asks
Public Sub Play(ByVal n As Integer)
    want = n
    If cur = n Then Exit Sub
    If Has(n) Then Start n
End Sub

Public Sub Stop()
    want = -1
    PaulaStop
    cur = -1
End Sub

Public Sub Volume(ByVal v As Integer)
    mvol = v
    If cur >= 0 Then PaulaVol cv * mvol \ 64
End Sub

Public Function Playing() As Integer
    Playing = cur
End Function

Public Function Drive() As Integer
    Drive = drv
End Function

' Has(n): 1 when song n can play now (on the music disc in a drive, or kept in memory)
Public Function Has(ByVal n As Integer) As Integer
    Has = 0
    If Find(n) >= 0 Then Has = 1 : Exit Function
    If CacheOf(n) >= 0 Then
        If cfill(CacheOf(n)) >= cntr(CacheOf(n)) Then Has = 1
    End If
End Function

' Find(n): song n's place in the music disc's list, -1 not on it (or no music disc)
Private Function Find(ByVal n As Integer) As Integer
    Dim intI As Integer
    Find = -1
    If drv < 0 Then Exit Function
    For intI = 0 To nsong - 1
        If sn(intI) = n Then Find = intI : Exit Function
    Next intI
End Function

' CacheOf(n): the memory kept for song n of this set, -1 none
Private Function CacheOf(ByVal n As Integer) As Integer
    Dim intI As Integer
    CacheOf = -1
    For intI = 0 To ncache - 1
        If ckey(intI) = n Then CacheOf = intI : Exit Function
    Next intI
End Function

' Start n: song n from its start (the ring emptied, Paula on silence until its first track)
Private Sub Start(ByVal n As Integer)
    Dim intI As Integer, intC As Integer
    ci = Find(n)
    intC = CacheOf(n)
    If ci < 0 Then
        If intC < 0 Then Exit Sub
        If cfill(intC) < cntr(intC) Then Exit Sub
    End If
    PaulaStop
    cur = n
    For intI = 0 To 7
        sst(intI) = 0
    Next intI
    wslot = 0 : nxt = 0 : expect = 0
    ' the memory for it: once, when there is room for the song whole
    If intC < 0 And ncache < 8 Then
        cptr(ncache) = Memory.AllocAny(CLng(sntr(ci)) * 5632)
        If cptr(ncache) <> 0 Then
            ckey(ncache) = n : cfill(ncache) = 0
            CopyInfo ncache, ci
            intC = ncache
            ncache = ncache + 1
        End If
    End If
    cc = intC
    PaulaGo
End Sub

' the song's details kept with its memory (8 words after the song's own list: the period, tracks,
' volume, last track's bytes)
Private Sub CopyInfo(ByVal c As Integer, ByVal i As Integer)
    cper(c) = sper(i) : cntr(c) = sntr(i) : cvol(c) = svol(i) : clast(c) = slast(i) : cloop(c) = sloop(i)
End Sub

' ---------------------------------------------------------------- once a frame
Public Sub Update()
    Dim intD As Integer
    If ring = 0 Then Exit Sub
    ' a slot to fill from memory (the song kept whole, or as far as it is kept)
    If cur >= 0 And cc >= 0 Then
        If sst(wslot) = 0 And nxt < cfill(cc) Then
            FromCache
            Exit Sub
        End If
    End If
    Select Case st
        Case 0       ' nothing under way: a track to read, or a drive to look at
            If cur >= 0 And drv >= 0 And ci >= 0 Then
                If sst(wslot) = 0 Then
                    If DiscGone(drv) Then Exit Sub
                    tgt = sfirst(ci) + nxt : purp = 1 : pd = drv
                    BeginRead
                    Exit Sub
                End If
            End If
            idle = idle + 1
            If idle > 100 And motor Then MotorOff
            If want >= 0 And want <> cur Then
                If Has(want) Then Start want : Exit Sub
            End If
            If drv >= 0 And ci >= 0 Then Exit Sub
            tmr = tmr + 1
            If tmr >= 25 Then
                tmr = 0
                Probe
            End If
        Case 1       ' the motor coming up to speed
            tmr = tmr + 1
            If Ready() Or tmr > 25 Then st = 2
        Case 2       ' the head to the track's cylinder, a step a frame
            Choose pd, 1
            If cyl(pd) < 0 Then
                If Track0() Then
                    cyl(pd) = 0
                Else
                    StepOut
                End If
                Exit Sub
            End If
            If cyl(pd) < tgt \ 2 Then
                StepIn : cyl(pd) = cyl(pd) + 1
            ElseIf cyl(pd) > tgt \ 2 Then
                StepOut : cyl(pd) = cyl(pd) - 1
            Else
                Side tgt And 1
                st = 3
            End If
        Case 3       ' settled: the read
            Choose pd, 1
            Side tgt And 1
            DmaRead
            tmr = 0 : st = 4
        Case 4       ' the read under way
            tmr = tmr + 1
            If DmaDone() Then
                st = 0
                Got
            ElseIf tmr > 30 Then
                DmaStop
                st = 0
                Failed
            End If
    End Select
End Sub

' BeginRead: track tgt of drive pd (its motor on first if it is off)
Private Sub BeginRead()
    idle = 0
    If motor = 0 Or sel <> pd Then
        MotorOn pd
        tmr = 0 : st = 1
    Else
        Choose pd, 1                     ' (chosen again: a look at another drive may have chosen it)
        st = 2
    End If
End Sub

' Got: the track read: the sectors found (11 wanted), then the header or the samples
Private Sub Got()
    Dim intN As Integer, intI As Integer
    intN = Sectors(tgt)
    If intN < 11 Then
        Failed
        Exit Sub
    End If
    tries = 0
    If purp = 0 Then
        Decode secs(0), hdr, 0
        Header
    Else
        For intI = 0 To 10
            Decode secs(intI), ring + CLng(wslot) * 5632 + intI * 512, 1
        Next intI
        Filled
    End If
End Sub

' Filled: slot wslot holds track nxt of the song (kept in memory too)
Private Sub Filled()
    Dim intL As Integer
    intL = 5632
    If nxt = sntr(ci) - 1 Then intL = slast(ci)
    If cc >= 0 Then
        If nxt = cfill(cc) And nxt < cntr(cc) Then
            CopyLong ring + CLng(wslot) * 5632, cptr(cc) + CLng(nxt) * 5632, 5632
            cfill(cc) = cfill(cc) + 1
        End If
    End If
    SlotDone intL
End Sub

' FromCache: slot wslot from the song's memory
Private Sub FromCache()
    Dim intL As Integer
    CopyLong cptr(cc) + CLng(nxt) * 5632, ring + CLng(wslot) * 5632, 5632
    intL = 5632
    If nxt = cntr(cc) - 1 Then intL = clast(cc)
    SlotDone intL
End Sub

' SlotDone len: the slot ready for Paula; the next track (round to the song's loop at its end)
Private Sub SlotDone(ByVal intL As Integer)
    Dim intN As Integer
    sln(wslot) = intL \ 2
    sst(wslot) = 1
    wslot = (wslot + 1) And 7
    nxt = nxt + 1
    If cc >= 0 Then intN = cntr(cc) Else intN = sntr(ci)
    If nxt >= intN Then
        If cc >= 0 Then nxt = cloop(cc) Else nxt = sloop(ci)
    End If
End Sub

' Failed: a read that didn't come right - again (four times), then the drive looked at again
Private Sub Failed()
    tries = tries + 1
    If tries < 4 Then
        If tries = 2 Then cyl(pd) = -1
        BeginRead
        Exit Sub
    End If
    tries = 0
    dsk(pd) = 0
    If pd = drv Then drv = -1
End Sub

' Header: the music disc's header (sector 0 of track 0) looked at: the set's, or not
Private Sub Header()
    Dim intI As Integer
    If PeekL(hdr) <> &H4E54434D Then
        dsk(pd) = 2
        Exit Sub
    End If
    If PeekW(hdr + 6) <> mk Then
        dsk(pd) = 2
        Exit Sub
    End If
    dsk(pd) = 1
    drv = pd
    nsong = PeekW(hdr + 10)
    If nsong > 8 Then nsong = 8
    For intI = 0 To nsong - 1
        sn(intI) = PeekW(hdr + 12 + intI * 16)
        sper(intI) = PeekW(hdr + 14 + intI * 16)
        sfirst(intI) = PeekW(hdr + 16 + intI * 16)
        sntr(intI) = PeekW(hdr + 18 + intI * 16)
        svol(intI) = PeekW(hdr + 20 + intI * 16)
        sloop(intI) = PeekW(hdr + 22 + intI * 16)
        slast(intI) = PeekW(hdr + 24 + intI * 16)
    Next intI
    ' the song playing goes on from this disc if it has it; else the one wanted
    If cur >= 0 Then
        ci = Find(cur)
        If ci < 0 And cc < 0 Then PaulaStop : cur = -1
    End If
    If want >= 0 And want <> cur And Find(want) >= 0 Then Start want
End Sub

' Probe: the drives looked at in turn: a disc put in since the last look has its header read
Private Sub Probe()
    Dim intD As Integer, intK As Integer
    For intK = 0 To ndrv - 1
        intD = ndrv - 1 - intK
        If dsk(intD) = 0 Or Changed(intD) Then
            If Present(intD) Then
                pd = intD : tgt = 0 : purp = 0
                BeginRead
                Exit Sub
            Else
                dsk(intD) = 3
            End If
        End If
    Next intK
End Sub

' DiscGone(d): the music disc taken out of drive d (then looked for again)
Private Function DiscGone(ByVal d As Integer) As Integer
    DiscGone = 0
    If Changed(d) Then
        dsk(d) = 0
        drv = -1
        DiscGone = 1
    End If
End Function

' ---------------------------------------------------------------- the drives (CIA-B port B, CIA-A port A)
' Changed(d): drive d's /CHANGE low: its disc was taken out since a step (a disc in it now or not)
Private Function Changed(ByVal d As Integer) As Integer
    Choose d, motor And (sel = d)
    Changed = ChangeLine()
End Function

' Present(d): a disc in drive d (a step makes /CHANGE go high again when there is)
Private Function Present(ByVal d As Integer) As Integer
    Choose d, motor And (sel = d)
    If ChangeLine() = 0 Then Present = 1 : Exit Function
    If cyl(d) > 0 Then
        StepOut : cyl(d) = cyl(d) - 1
    Else
        StepIn : StepOut
    End If
    Present = 1 - ChangeLine()
End Function

' MotorOn d: drive d chosen with its motor on (any other's off)
Private Sub MotorOn(ByVal d As Integer)
    If motor And sel <> d Then MotorOff
    sel = d
    Choose d, 1
    motor = 1
End Sub

Private Sub MotorOff()
    Choose sel, 0
    Deselect
    motor = 0
End Sub

' Choose d, m: drive d chosen, its motor m (the drive takes the motor line as it is chosen)
Private Sub Choose(ByVal d As Integer, ByVal m As Integer)
#asm
            movea.l (sp)+, a0
            move.w (a0), d1
            movea.l (sp)+, a0
            move.w (a0), d2
            moveq #-1, d0               ; none chosen, the motor line high (off)
            tst.w d2
            beq amc_off
            bclr #7, d0                 ; motor on: the line low
amc_off:
            bset #2, d0                 ; side 0
            move.b d0, $BFD100
            addq.w #3, d1
            bclr d1, d0                 ; the drive chosen
            move.b d0, $BFD100
            move.b d0, amc_pb
            bra amc_x
amc_pb:     dc.b $FF, 0
amc_x:
#endasm
End Sub

Private Sub Deselect()
#asm
            move.b #$FF, $BFD100
            move.b #$FF, fn_musicdisc_choose_amc_pb
#endasm
End Sub

' ChangeLine(): 1 when /CHANGE is low
Private Function ChangeLine() As Integer
#asm
            moveq #0, d0
            btst #2, $BFE001
            bne amcl_h
            moveq #1, d0
amcl_h:
            movea.l (sp)+, a0
            move.w d0, (a0)
#endasm
End Function

Private Function Ready() As Integer
#asm
            moveq #0, d0
            btst #5, $BFE001
            bne amr_n
            moveq #1, d0
amr_n:
            movea.l (sp)+, a0
            move.w d0, (a0)
#endasm
End Function

Private Function Track0() As Integer
#asm
            moveq #0, d0
            btst #4, $BFE001
            bne amt_n
            moveq #1, d0
amt_n:
            movea.l (sp)+, a0
            move.w d0, (a0)
#endasm
End Function

' StepIn / StepOut: one step of the chosen drive's head (in: a higher cylinder). Called a frame
' apart (more than the 3 thousandths a step wants); StepIn then StepOut at once waits between
Private Sub StepIn()
    StepDir 0
End Sub

Private Sub StepOut()
    StepDir 2
End Sub

Private Sub StepDir(ByVal dirb As Integer)
#asm
            movea.l (sp)+, a0
            move.w (a0), d1
            move.b fn_musicdisc_choose_amc_pb, d0
            andi.b #$FC, d0
            or.b d1, d0
            ori.b #1, d0
            move.b d0, $BFD100          ; the direction
            bclr #0, d0
            move.b d0, $BFD100          ; /STEP low
            bset #0, d0
            move.b d0, $BFD100          ; high: the step
            move.b d0, fn_musicdisc_choose_amc_pb
            move.b $DFF006, d1          ; 3 thousandths (50 lines) before anything else
            moveq #50, d2
ams_l:
            cmp.b $DFF006, d1
            beq ams_l
            move.b $DFF006, d1
            dbra d2, ams_l
#endasm
End Sub

' Side s: the head (0 the lower, 1 the upper)
Private Sub Side(ByVal s As Integer)
#asm
            movea.l (sp)+, a0
            move.w (a0), d1
            move.b fn_musicdisc_choose_amc_pb, d0
            bset #2, d0
            tst.w d1
            beq amsd_0
            bclr #2, d0
amsd_0:
            move.b d0, $BFD100
            move.b d0, fn_musicdisc_choose_amc_pb
            move.b $DFF006, d1          ; the head's switch: 2 lines (a tenth of a thousandth)
            moveq #1, d2
amsd_l:
            cmp.b $DFF006, d1
            beq amsd_l
            move.b $DFF006, d1
            dbra d2, amsd_l
#endasm
End Sub

' ---------------------------------------------------------------- the disc DMA
' DmaRead: the chosen drive's track under the head into raw (12800 bytes from a sync mark)
Private Sub DmaRead()
#asm
            lea $DFF000, a5
            move.w #$4000, $24(a5)      ; DSKLEN: off
            move.w #$7F00, $9E(a5)      ; ADKCON: the disc's bits off ...
            move.w #$9500, $9E(a5)      ; ... MFM, wait for the sync word, fast
            move.w #$4489, $7E(a5)      ; DSKSYNC
            move.l {raw}, $20(a5)       ; DSKPT
            move.w #$0002, $9C(a5)      ; INTREQ: DSKBLK cleared
            move.w #$8210, $96(a5)      ; DMACON: the disc's DMA on
            move.w #$8000+6400, $24(a5)
            move.w #$8000+6400, $24(a5) ; DSKLEN twice: the read starts
#endasm
End Sub

Private Function DmaDone() As Integer
#asm
            moveq #0, d0
            btst #1, $DFF01F            ; INTREQR: DSKBLK
            beq amd_n
            move.w #$4000, $DFF024
            move.w #$0002, $DFF09C
            moveq #1, d0
amd_n:
            movea.l (sp)+, a0
            move.w d0, (a0)
#endasm
End Function

Private Sub DmaStop()
#asm
            move.w #$4000, $DFF024
            move.w #$0002, $DFF09C
#endasm
End Sub

' Sectors(t): the sectors of track t found in raw: secs(s) the place of sector s's header (just
' past its sync marks); how many (each found once). No checksums (a bad sector is a click)
Private Function Sectors(ByVal t As Integer) As Integer
#asm
            movea.l (sp)+, a0
            move.w (a0), d7             ; the track
            lea {secs}, a3
            moveq #10, d0
ams_c:
            clr.l (a3)+
            dbra d0, ams_c
            lea {secs}, a3
            movea.l {raw}, a0
            lea 12800(a0), a1
            move.l #$55555555, d5
            moveq #0, d6                ; the found ones (bits)
            bra ams_marks
ams_scan:
            cmpa.l a1, a0
            bcc ams_done
            cmpi.w #$4489, (a0)+
            bne ams_scan
ams_marks:
            cmpa.l a1, a0
            bcc ams_done
            cmpi.w #$4489, (a0)
            bne ams_head
            addq.l #2, a0
            bra ams_marks
ams_head:
            lea 1080(a0), a2
            cmpa.l a1, a2
            bhi ams_done
            move.l (a0), d0
            move.l 4(a0), d1
            and.l d5, d0
            and.l d5, d1
            add.l d0, d0
            or.l d1, d0                 ; $FF, the track, the sector, to the gap
            rol.l #8, d0
            cmpi.b #$FF, d0
            bne ams_scan
            rol.l #8, d0
            cmp.b d7, d0
            bne ams_scan
            rol.l #8, d0
            moveq #0, d2
            move.b d0, d2
            cmpi.w #11, d2
            bcc ams_scan
            bset d2, d6
            lsl.w #2, d2
            move.l a0, 0(a3, d2.w)
            lea 1080(a0), a0
            bra ams_scan
ams_done:
            moveq #0, d0                ; how many
            moveq #10, d1
ams_n:
            btst d1, d6
            beq ams_n1
            addq.w #1, d0
ams_n1:
            dbra d1, ams_n
            movea.l (sp)+, a0
            move.w d0, (a0)
#endasm
End Function

' Decode at, dest, blit: sector at (its header's place) to dest (512 bytes): by the blitter
' (blit 1: dest in chip RAM) or the 68000 (0)
Private Sub Decode(ByVal at As Long, ByVal dest As Long, ByVal blit As Integer)
#asm
            movea.l (sp)+, a0
            movea.l (a0), a1            ; the header
            movea.l (sp)+, a0
            movea.l (a0), a2            ; to
            movea.l (sp)+, a0
            move.w (a0), d0
            lea 56(a1), a3              ; the odd bits
            lea 512(a3), a4             ; the even bits
            tst.w d0
            beq amdc_cpu
            lea $DFF000, a5
            tst.w 2(a5)
amdc_w:
            btst #6, 2(a5)
            bne amdc_w
            ; D = (A << 1 and $AAAA) or (B and $5555): descending (the shift is to the left), C $5555
            lea 510(a3), a3
            lea 510(a4), a4
            lea 510(a2), a2
            move.l a3, $50(a5)          ; A
            move.l a4, $4C(a5)          ; B
            move.l a2, $54(a5)          ; D
            move.w #$5555, $70(a5)      ; BLTCDAT
            move.l #$FFFFFFFF, $44(a5)
            clr.l $64(a5)               ; AMOD, DMOD
            clr.w $62(a5)               ; BMOD
            move.w #$1DD8, $40(a5)      ; BLTCON0: A shifted 1, A B D, the minterm
            move.w #$0002, $42(a5)      ; BLTCON1: descending
            move.w #$4001, $58(a5)      ; BLTSIZE: 256 rows of 1 word
            tst.w 2(a5)
amdc_w2:
            btst #6, 2(a5)
            bne amdc_w2
            bra amdc_x
amdc_cpu:
            move.l #$55555555, d5
            moveq #127, d0
amdc_l:
            move.l (a3)+, d1
            move.l (a4)+, d2
            and.l d5, d1
            and.l d5, d2
            add.l d1, d1
            or.l d2, d1
            move.l d1, (a2)+
            dbra d0, amdc_l
amdc_x:
#endasm
End Sub

' ---------------------------------------------------------------- Paula (channels 0 and 1)
' PaulaInit: the level 4 interrupt taken over (audio channel 0's: the next slot as each starts)
Private Sub PaulaInit()
#asm
            move.l #amp_isr, $70.w
            move.w #$0003, $DFF096      ; DMACON: channels 0, 1 off
            move.w #$0780, $DFF09A      ; INTENA: audio 0-3's off ...
            move.w #$0780, $DFF09C
            move.w #$C080, $DFF09A      ; ... audio 0's on
            bra amp_end
amp_isr:
            movem.l d0-d1/a0-a1, -(sp)
            move.w $DFF01E, d0
            move.w #$0780, $DFF09C      ; audio's taken back
            move.w #$0780, $DFF09C
            btst #7, d0
            beq amp_x
            lea {sst}, a0
            move.w {plays}, d1        ; the slot that has finished: free
            bmi amp_nf
            add.w d1, d1
            clr.w 0(a0, d1.w)
amp_nf:
            move.w {latched}, d1        ; the one starting now
            move.w d1, {plays}
            bmi amp_ns
            addq.w #1, d1
            andi.w #7, d1
            move.w d1, {expect}
amp_ns:
            move.w {expect}, d1         ; the next: the slot expected if it is ready, else silence
            add.w d1, d1
            tst.w 0(a0, d1.w)
            beq amp_sil
            move.w {expect}, {latched}
            lea {sln}, a1
            move.w 0(a1, d1.w), d0      ; its length (words)
            moveq #0, d1
            move.w {expect}, d1
            mulu #5632, d1
            add.l {ring}, d1
            move.l d1, $DFF0A0
            move.l d1, $DFF0B0
            move.w d0, $DFF0A4
            move.w d0, $DFF0B4
            bra amp_x
amp_sil:
            move.w #-1, {latched}
            move.l {sil}, $DFF0A0
            move.l {sil}, $DFF0B0
            move.w #512, $DFF0A4
            move.w #512, $DFF0B4
amp_x:
            movem.l (sp)+, d0-d1/a0-a1
            rte
amp_end:
#endasm
End Sub

' PaulaGo: channels 0 and 1 on at the song's period and volume (silence first: the interrupt
' then gives them the slots as they come)
Private Sub PaulaGo()
    Dim intP As Integer, intV As Integer
    If cc >= 0 Then intP = cper(cc) : intV = cvol(cc) Else intP = sper(ci) : intV = svol(ci)
    latched = -1 : plays = -1 : expect = 0 : cv = intV
    PaulaRegs intP, intV * mvol \ 64
End Sub

Private Sub PaulaRegs(ByVal p As Integer, ByVal v As Integer)
#asm
            movea.l (sp)+, a0
            move.w (a0), d0
            movea.l (sp)+, a0
            move.w (a0), d1
            lea $DFF000, a5
            move.w #$0003, $96(a5)
            move.l {sil}, $A0(a5)
            move.l {sil}, $B0(a5)
            move.w #512, $A4(a5)
            move.w #512, $B4(a5)
            move.w d0, $A6(a5)
            move.w d0, $B6(a5)
            move.w d1, $A8(a5)
            move.w d1, $B8(a5)
            move.w #$8203, $96(a5)      ; DMACON: channels 0 and 1 on (together)
#endasm
End Sub

Private Sub PaulaVol(ByVal v As Integer)
#asm
            movea.l (sp)+, a0
            move.w (a0), d0
            move.w d0, $DFF0A8
            move.w d0, $DFF0B8
#endasm
End Sub

Private Sub PaulaStop()
#asm
            move.w #$0003, $DFF096
            clr.w $DFF0A8
            clr.w $DFF0B8
            move.w #-1, {latched}
            move.w #-1, {plays}
#endasm
End Sub

' ---------------------------------------------------------------- bytes
Private Sub Zero(ByVal a As Long, ByVal n As Integer)
#asm
            movea.l (sp)+, a0
            movea.l (a0), a1
            movea.l (sp)+, a0
            move.w (a0), d0
            lsr.w #2, d0
            subq.w #1, d0
amz_l:
            clr.l (a1)+
            dbra d0, amz_l
#endasm
End Sub

Private Sub CopyLong(ByVal src As Long, ByVal dst As Long, ByVal n As Integer)
#asm
            movea.l (sp)+, a0
            movea.l (a0), a1
            movea.l (sp)+, a0
            movea.l (a0), a2
            movea.l (sp)+, a0
            move.w (a0), d0
            lsr.w #4, d0
            subq.w #1, d0
amcp_l:
            move.l (a1)+, (a2)+
            move.l (a1)+, (a2)+
            move.l (a1)+, (a2)+
            move.l (a1)+, (a2)+
            dbra d0, amcp_l
#endasm
End Sub

Private Function PeekW(ByVal a As Long) As Integer
#asm
            movea.l (sp)+, a0
            movea.l (a0), a1
            movea.l (sp)+, a0
            move.w (a1), (a0)
#endasm
End Function

Private Function PeekL(ByVal a As Long) As Long
#asm
            movea.l (sp)+, a0
            movea.l (a0), a1
            movea.l (sp)+, a0
            move.l (a1), (a0)
#endasm
End Function
