' fs_fw3.bas - the CPC firmware's FileSystem with a file read and a file written at once
' (#Const FS_HANDLES = 2): a file copied byte by byte, then read back. test/regress.sh.
' (c) 2026 Cyborg Unicorn Pty Ltd - MIT License
#Const FS_HANDLES = 2
Option Explicit
Dim a As Integer, b As Integer, c As Integer, i As Integer, s As Integer, n As Integer
Print "FW3 max"; FileSystem.Capability("MAXOPEN");
a = FileSystem.Open("SRC.TXT", FileSystem.ForWrite)
For i = 1 To 3000
  s = FileSystem.WriteByte(a, 65 + (i Mod 26))
Next
Print " w"; a; FileSystem.Close(a);
a = FileSystem.Open("SRC.TXT", FileSystem.ForRead)
b = FileSystem.Open("DST.TXT", FileSystem.ForWrite)
c = FileSystem.Open("X.TXT", FileSystem.ForWrite)
Print " h"; a; b; c;
n = 0
Do While Not FileSystem.Eof(a)
  s = FileSystem.WriteByte(b, FileSystem.ReadByte(a) + 32)
  n = n + 1
Loop
Print " copied"; n; FileSystem.Close(a); FileSystem.Close(b); FileSystem.Close(b);
a = FileSystem.Open("DST.TXT", FileSystem.ForRead)
s = 0 : n = 0
Do While Not FileSystem.Eof(a)
  n = n + 1
  If FileSystem.ReadByte(a) <> 97 + (n Mod 26) Then s = s + 1
Loop
Print " read"; n; " wrong"; s; FileSystem.Close(a)
