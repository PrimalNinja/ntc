' Sprites.bas - Vdp.Sprites: the sprite table with every sprite the backdrop does not use (312),
' then a small table again (the big one's sprites gone). test/ngregress.sh runs it twice:
' --const=BACK for the second part. (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
Option Explicit
Dim i As Integer
Vdp.Init
Vdp.Backdrop Vdp.Rgb(0, 0, 4)
Vdp.Colors Dat.Pal(), 16 * 16, 16
Vdp.Map 0, 16, 0
Vdp.Sprites 312
For i = 0 To 311
  Vdp.Sprite i, (i Mod 16) * 16, 32 + (i \ 16) * 9, 1, 3
Next
Vdp.Update
For i = 1 To 20 : Frame : Next
#If BACK
Vdp.Sprites 40
For i = 0 To 39
  Vdp.Sprite i, (i Mod 16) * 16, 32 + 100 + (i \ 16) * 9, 1, 3
Next
Vdp.Update
For i = 1 To 20 : Frame : Next
#End If
Print "count"; Vdp.Count(); " end"
