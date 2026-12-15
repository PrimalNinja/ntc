' fs_handles.bas - CP/M's FileSystem with six files open at once (Option Files 6; two
' without it). test/regress.sh. (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
Option Files 6
Option Explicit
Dim h(8) As Integer, i As Integer, j As Integer, s As Integer
Print "FSH max"; FileSystem.Capability("MAXOPEN");
For i = 1 To 7
  h(i) = FileSystem.Open("F" + Chr$(48 + i) + ".TXT", FileSystem.ForWrite)
  Print h(i);
Next
For j = 1 To 300
  For i = 1 To 6
    s = FileSystem.WriteByte(h(i), 64 + i)
  Next
Next
For i = 1 To 6
  s = FileSystem.Close(h(i))
Next
For i = 1 To 6
  h(i) = FileSystem.Open("F" + Chr$(48 + i) + ".TXT", FileSystem.ForRead)
Next
s = 0
For j = 1 To 300
  For i = 1 To 6
    If FileSystem.ReadByte(h(i)) <> 64 + i Then s = s + 1
  Next
Next
Print " wrong"; s
For i = 1 To 6
  s = FileSystem.Close(h(i))
Next
