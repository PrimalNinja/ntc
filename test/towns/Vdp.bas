' Vdp.bas - the FM Towns' Vdp class: the backdrop's bands at the lines BackLines gives (and the
' usual ones), the sprite table's size (Sprites / Count). What the screen holds is read back
' with GPixel and printed; test/townsregress.sh checks the transcript.
' (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
Option Explicit
Dim pal(255) As Integer, pic(24575) As Integer
Dim x As Integer, y As Integer, c As Integer, i As Integer
' the picture: lines 0-95 colour 1, 96-143 colour 2, 144-191 colour 3; column 0 colour 4
pal(1) = &H7C00 : pal(2) = &H03E0 : pal(3) = &H001F : pal(4) = &H7FFF
For y = 0 To 191
  c = 3
  If y < 144 Then c = 2
  If y < 96 Then c = 1
  i = y * 128
  pic(i) = 4 + c * 256
  For x = 1 To 127
    pic(i + x) = c * 257
  Next
Next
Vdp.Init
Vdp.Load VarPtr(pic), VarPtr(pal)
' the usual bands (0, 56, 112, 152), band 1 scrolled 8: line 60 is in band 1, its column 0 at x 248
Vdp.Bands 0, 8, 0, 0
Vdp.Blit
Print "usual "; Hex$(Vdp.GPixel(100, 42)); " "; Hex$(Vdp.GPixel(248, 32 + 60)); " "; Hex$(Vdp.GPixel(0, 32 + 60)); " "; Hex$(Vdp.GPixel(0, 32 + 150))
' lines that do not go up are refused; then three bands at 0, 96, 144
If Vdp.BackLines(5, 4, 3) Then Print "bad lines taken" Else Print "bad lines refused"
If Vdp.BackLines(96, 144, 192) Then Print "lines ok" Else Print "lines BAD"
Vdp.Blit
Print "lines "; Hex$(Vdp.GPixel(100, 42)); " "; Hex$(Vdp.GPixel(248, 32 + 60)); " "; Hex$(Vdp.GPixel(0, 32 + 60)); " "; Hex$(Vdp.GPixel(248, 32 + 100)); " "; Hex$(Vdp.GPixel(0, 32 + 100)); " "; Hex$(Vdp.GPixel(100, 32 + 143)); " "; Hex$(Vdp.GPixel(100, 32 + 144)); " "; Hex$(Vdp.GPixel(0, 32 + 150))
' the sprite table
Print "sprites"; Vdp.Count();
Vdp.Sprites 1024 : Print Vdp.Count();
Vdp.Sprites 5000 : Print Vdp.Count();
Vdp.Sprites 0 : Print Vdp.Count();
Vdp.Sprites 300 : Print Vdp.Count()
Print "end"
