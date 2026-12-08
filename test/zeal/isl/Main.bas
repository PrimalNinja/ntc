' Interrupt classes on the zeal platform (test/zealregress.sh): the frame interrupt, about 60 a
' second. Three classes - 60 a second, 10 a second, every frame - counted over two seconds.
Dim t0 As Integer
t0 = Ticks
Do : Frame : Loop Until Ticks - t0 >= 120
Print "sixty"; Sixty.Count >= 110; Sixty.Count <= 125; " ten"; Ten.Count >= 17; Ten.Count <= 22; " frames"; Frames.Count >= 110
Print "ten<sixty "; Ten.Count < Sixty.Count
Print "done"
End
