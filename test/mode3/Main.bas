' Mode 3 (cpc, cpcfw): the fast text mode. test/regress.sh runs this as it is and with Mode 2
' in place of Mode 3 (sed): the two screens must be the same - the text, the wrap at the edge,
' the roll at the bottom (140 lines: the screen's offset goes right round screen memory),
' Input with backspace, Locate, a new line straight after a wrap, the characters from 128 and
' the control codes (the firmware's on cpcfw), Cls after rolls and Mode back to 1.
Dim i As Integer
Dim a As String
Mode 3
For i = 1 To 140
  Print i; " ";
  If i Mod 7 = 0 Then Print "the quick brown fox jumps over the lazy dog 0123456789 THE QUICK BROWN FOX {}~|";
  If i Mod 5 = 0 Then Print Chr$(200); "hi"; Chr$(255);
  If i Mod 11 = 0 Then Print "bell"; Chr$(7); " feed"; Chr$(10); "back"; Chr$(13); "X";
  Print "*"
Next i
Input "Name"; a
Print "Hello "; a; "!"
Locate 70, 3: Print "wrap past the edge";
Locate 78, 25: Print "roll at the corner"
Print String$(80, "=");
Print "after a full row"
If a = "cls" Then
  Cls
  Print "cleared"
  For i = 1 To 30
    Print "again"; i
  Next i
  Mode 1
  Print "mode 1"
End If
Print "end"
