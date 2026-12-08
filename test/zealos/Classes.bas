' the zealos platform's classes (test/zealosregress.sh): System, StdIO through the OS's video
' driver, Keys. The last line depends on the test's keys.
Option Explicit
Dim i As Integer, t As Integer

Print "plat "; System.Platform; " hz"; System.FrameRate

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
Print " col"; StdIO.Column(); " row"; StdIO.Row() > 2; " of"; StdIO.Cols(); StdIO.RowCount()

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
