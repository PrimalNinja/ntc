' the zealos platform's FileSystem class (test/zealosregress.sh): files on the host drive (H:)
' through the OS's calls - whole files, open files (bytes, blocks over a 16K page's edge,
' lines), Seek and Eof, a folder's entries, the disks.
Option Explicit
Dim b(299) As Byte, c(299) As Byte, big(20000) As Byte
Dim h As Integer, i As Integer, n As Integer, bad As Integer, s As String, z As Long

Print "vol "; FileSystem.Volumes(); " cur "; FileSystem.CurrentVolume()
Print "sel"; FileSystem.SelectVolume("H"); " "; FileSystem.CurrentVolume()
For i = 0 To 299 : b(i) = (i * 7) And 255 : Next
Print "save"; FileSystem.Save("one.dat", VarPtr(b), 300);
Print " exists"; FileSystem.Exists("one.dat"); FileSystem.Exists("none.dat");
z = FileSystem.Size("one.dat")
Print " size"; z; FileSystem.Size("none.dat")
n = FileSystem.Load("one.dat", VarPtr(c), 300)
bad = 0
For i = 0 To 299 : If c(i) <> b(i) Then bad = bad + 1
Next
Print "load"; n; " bad"; bad; " small"; FileSystem.Load("one.dat", VarPtr(c), 100)

' a block that crosses a 16K page's edge (20001 bytes), written and read back
For i = 0 To 20000 : big(i) = (i * 3 + (i \ 256)) And 255 : Next
Print "big"; FileSystem.Save("big.dat", VarPtr(big), 20001);
For i = 0 To 20000 : big(i) = 0 : Next
n = FileSystem.Load("big.dat", VarPtr(big), 20001)
bad = 0
For i = 0 To 20000 : If big(i) <> ((i * 3 + (i \ 256)) And 255) Then bad = bad + 1
Next
Print n; " bad"; bad

' lines, bytes, Seek, Eof
h = FileSystem.Open("text.txt", FileSystem.ForWrite)
Print "open"; h > 1; FileSystem.WriteLine(h, "first line"); FileSystem.WriteLine(h, "second"); FileSystem.WriteByte(h, 65); FileSystem.Close(h)
h = FileSystem.Open("text.txt", FileSystem.ForRead)
s = FileSystem.ReadLine(h)
Print "["; s; "] eof"; FileSystem.Eof(h);
s = FileSystem.ReadLine(h)
Print " ["; s; "]"; FileSystem.ReadByte(h); FileSystem.Eof(h); FileSystem.ReadByte(h)
Print "seek"; FileSystem.Seek(h, 6); " ["; FileSystem.ReadLine(h); "]"; FileSystem.Close(h)
h = FileSystem.Open("text.txt", FileSystem.ForUpdate)
n = FileSystem.Seek(h, 0) : n = FileSystem.WriteByte(h, 70) : n = FileSystem.Seek(h, 0)
Print "update ["; FileSystem.ReadLine(h); "]"; FileSystem.Close(h)
Print "nofile"; FileSystem.Open("none.dat", FileSystem.ForRead); " mode"; FileSystem.Open("x", 9); " rename"; FileSystem.Rename("a", "b")

' the folder: its entries (in the host's order - counted, and looked for by name)
n = 0 : bad = 0
For i = 1 To 20
  s = FileSystem.DirEntry(i)
  If s = "" Then Exit For
  n = n + 1
  If s = "one.dat" Or s = "big.dat" Or s = "text.txt" Or s = "t.bin" Then bad = bad + 1
Next
Print "dir"; n >= 4; bad
Print "del"; FileSystem.Delete("one.dat"); FileSystem.Delete("big.dat"); FileSystem.Delete("text.txt"); FileSystem.Exists("one.dat"); FileSystem.Delete("one.dat")
Print "caps"; FileSystem.Capability("SAVE"); FileSystem.Capability("RENAME"); FileSystem.Capability("MAXOPEN")
Print "end"
End
