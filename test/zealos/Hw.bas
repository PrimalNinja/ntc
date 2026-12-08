' Hw.bas - the Zeal's hardware classes under Zeal 8-bit OS: Vdp (the video board's tiles, sprites,
' colours, what is read back from its memory), Psg, Pcm, Pad, Stream, Loader. TUNE.MUS and DATA.BIN
' are in the program's folder (zealosregress.sh makes them).
Option Explicit
Dim i As Integer, x As Integer, y As Integer, n As Integer, bad As Integer
Dim t(255) As Integer
Dim buf(1535) As Integer          ' scratch memory: 3072 bytes (tiles, samples, a file)
Dim m As Integer
m = VarPtr(buf)
Print "rgb:"; Hex$(Vdp.Rgb(255, 255, 255)); " "; Hex$(Vdp.Rgb(255, 0, 0)); " "; Hex$(Vdp.Rgb(0, 255, 0)); " "; Hex$(Vdp.Rgb(0, 0, 255))
Vdp.Mode Vdp.Tiles320
Vdp.Color 1, Vdp.Rgb(255, 0, 0)
Vdp.Color 2, Vdp.Rgb(0, 255, 0)
Vdp.Color 3, Vdp.Rgb(0, 0, 255)
Vdp.Color 4, Vdp.Rgb(255, 255, 0)
Vdp.Color 0, 0
' tile 0: empty. tile 1: a red box with a green cross. tile 2: blue
For i = 0 To 255 : Poke m + i, 0 : Next
Vdp.Tiles m, 0, 1
For i = 0 To 255
  x = i And 15 : y = i \ 16
  If x = y Or x = 15 - y Then Poke m + i, 2 Else Poke m + i, 1
  If x = 0 Or y = 0 Then Poke m + i, 4
Next
Vdp.Tiles m, 1, 1
For i = 0 To 255 : Poke m + i, 3 : Next
Vdp.Tiles m, 2, 1
Vdp.Fill 0, 0, 0, 80, 40, 2
Vdp.Fill 1, 0, 0, 80, 40, 0
Vdp.Fill 0, 2, 2, 5, 3, 1
Vdp.Cell 1, 10, 10, 1
Vdp.Font 32, 4, 0
Vdp.Text 1, 1, 12, "HELLO ZEAL 0123", 32
Vdp.HideAll
Vdp.Sprite 0, 100, 100, 1, 0
Vdp.Sprite 1, 120, 100, 1, Vdp.FlipX
Vdp.Sprite 2, -8, 60, 1, 0
Vdp.ScrollX 0, 8
Dim p1 As Integer, p2 As Integer
p1 = Vdp.Peek(Vdp.MemLayer0 + 2 * 80 + 2) : p2 = Vdp.Peek(Vdp.MemLayer1 + 10 * 80 + 10)
Vdp.Mode Vdp.Text640
Print "peek:"; p1; p2
Psg.Wave 0, Psg.Square, 4
Psg.Wave 3, Psg.Noise, 0
Psg.Play 0, 389, 10, 15, 4
Print "busy:"; Psg.Busy(0); Psg.Busy(1)
For i = 1 To 5
  Psg.Update
Next
Print "after:"; Psg.Busy(0)
Psg.Voice 1, 1000, 3
Psg.Pan 1, Psg.Left
Psg.Volume 4, 2
Psg.Stop 1
Psg.Quiet
For i = 0 To 599 : Poke m + i, i And 255 : Next
Pcm.Rate 3
Pcm.Play m, 600
n = 0
While Pcm.Busy()
  Pcm.Update
  n = n + 1
Wend
Print "pcm updates:"; n > 1
Print "pad:"; Pad.Read(1); Pad.Read(2) And 4095
Print "stream none:"; Stream.Open("NOPE.MUS"); Stream.Playing()
Print "stream:"; Stream.Open("TUNE.MUS"); Stream.Playing()
For i = 1 To 200
  Stream.Fill
Next
Stream.Close
Print "closed:"; Stream.Playing()
' once: the file closed at its end (6000 samples: well inside 400 Fills)
Stream.Once 1
Print "once:"; Stream.Open("TUNE.MUS"); Stream.Playing()
For i = 1 To 400
  Stream.Fill
  Frame
Next
Print "once done:"; Stream.Playing()
Stream.Once 0
n = Loader.Load("NOPE.BIN", m, 100)
Print "missing:"; n
n = Loader.Load("DATA.BIN", m, 100)
Print "too big:"; n
n = Loader.Load("DATA.BIN", m, 3072)
Print "3000:"; n
bad = 0
For i = 0 To 2999
  If Peek(m + i) <> ((i * 7) And 255) Then bad = bad + 1
Next
Print "bad:"; bad
Print "end"
