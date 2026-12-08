' the zeal platform's classes (test/zealregress.sh): System, Memory (every page above the
' program's own 64K, marked and read back), StdIO, Keys. The last line depends on the test's keys.
Option Explicit
Option Memory Heap Pages
Dim n As Integer, pg As Integer, a As Integer, i As Integer, count As Integer, bad As Integer
Dim t As Integer, p As Long

Print "plat "; System.Platform; " hz"; System.FrameRate
Print "own"; System.Page(0); System.Page(1); System.Page(2); System.Page(3); " none"; System.Page(4)
n = Memory.Pages()
Print "pages"; n; " free"; Memory.FreePages(); " ram"; Memory.RamSize(); " banks"; Memory.Banks()

' every free page taken and marked with its own number, at both ends
count = 0
Do
    pg = Memory.AllocPage(Memory.TypeUser)
    If pg < 1 Then Exit Do
    a = Memory.SelectPage(pg)
    Poke a, pg And 255
    Poke a + 1, pg \ 256
    Poke a + &H3FFF, (pg * 7) And 255
    count = count + 1
Loop
' ... and read back: a page that was two would have the later number
bad = 0
For pg = 1 To n
    If Memory.PageType(pg) = Memory.TypeUser Then
        a = Memory.SelectPage(pg)
        If Peek(a) <> (pg And 255) Or Peek(a + 1) <> (pg \ 256) Or Peek(a + &H3FFF) <> ((pg * 7) And 255) Then bad = bad + 1
    End If
Next pg
a = Memory.SelectPage(1)
Print "taken"; count; " bad"; bad; " free"; Memory.FreePages(); " win"; System.Page(1)
' the heap: with every page taken there is no room; with one given back there is
p = Memory.Alloc(1000)
Print "alloc"; p <> 0;
a = Memory.FreePage(n)
p = Memory.Alloc(1000)
Print p <> 0; " page"; Memory.PageOf(p) > 0
Memory.WriteWord p, 12345
Print "word"; Memory.ReadWord(p)

' the clock: about 60 a second (the frame interrupt), counted while 30 frames go by
t = System.Ticks()
For i = 1 To 30
    Frame
Next i
t = System.Ticks() - t
Print "ticks"; t >= 29 And t <= 32

' colours, the cursor's place
StdIO.Colour 14, 1
Print "yellow on blue";
StdIO.Colour 15, 0
Print " col"; StdIO.Column(); " row"; StdIO.Row(); " of"; StdIO.Cols(); StdIO.RowCount()

' the joystick (the cursor keys and Space) and a key: idle now; then up to 10 seconds for either
Print "joy"; Keys.Joystick(0); " key"; Keys.Down(Keys.KeyQ)
For i = 1 To 600
    If Keys.Joystick(0) <> 0 Or Keys.Down(Keys.KeyQ) Then Exit For
    Frame
Next i
Frame
Print "joy"; Keys.Joystick(0); " key"; Keys.Down(Keys.KeyQ)
Print "end"
End
