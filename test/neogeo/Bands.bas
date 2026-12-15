' Bands.bas - Vdp.BackLines: a backdrop in three bands at lines 0, 96 and 144 (the tool's
' --bands=96,144), band 1 scrolled 8. Lines that do not go up are refused. test/ngregress.sh
' checks the transcript and the picture. (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
Option Explicit
Vdp.Init
Vdp.Backdrop Vdp.Rgb(0, 0, 8)
If Vdp.BackLines(150, 100, 50) Then Print "bad lines taken" Else Print "bad lines refused"
If Vdp.BackLines(1, 2, 3) Then Print "15 tiles taken" Else Print "15 tiles refused"
If Vdp.BackLines(96, 144, 192) Then Print "lines ok" Else Print "lines BAD"
Vdp.Back 4, Dat.Pal() + 32
Vdp.Bands 0, 8, 0, 0
Print "end"
