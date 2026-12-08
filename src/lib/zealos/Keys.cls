' Keys - the keyboard as keys held down. NTC platform class: Zeal 8-bit OS (the Zeal 8-bit Computer)
'
' Inkey / Inkey$ give characters typed; Keys tells whether a key is held down right now - for
' games: several at once, held keys, no auto repeat. Key numbers are the PS/2 keyboard's scan
' codes (set 2): a key's code, + 128 for the keys whose code comes after &HE0 (the cursor
' keys, the right Control and Alt, Insert, Delete, Home, End ...); the constants below name
' the usual ones. The interrupt keeps the keys' state as their codes arrive; a call lets a
' waiting one in first (turbo and normal mode).
'   If Keys.Down(Keys.KeyLeft) Then x = x - 1
'   j = Keys.Joystick(0) : If j And Keys.JoyFire1 Then ...

' ---- key numbers
Public Const KeyUp = 245          ' &HE0 &H75
Public Const KeyRight = 244
Public Const KeyDown = 242
Public Const KeyLeft = 235
Public Const KeyEnter = 90
Public Const KeyReturn = 90
Public Const KeyShift = 18        ' the left one (the right one: 89)
Public Const KeyControl = 20      ' the left one (the right one: 148)
Public Const KeyAlt = 17          ' the left one (the right one: 145)
Public Const KeySpace = 41
Public Const KeyEsc = 118
Public Const KeyTab = 13
Public Const KeyCaps = 88
Public Const KeyDel = 102         ' Backspace (Delete: 241, Insert: 240)
Public Const KeyHome = 236
Public Const KeyEnd = 233
Public Const KeyPageUp = 253
Public Const KeyPageDown = 250
Public Const KeyF1 = 5
Public Const KeyF2 = 6
Public Const KeyF3 = 4
Public Const KeyF4 = 12
Public Const KeyF5 = 3
Public Const KeyF6 = 11
Public Const KeyF7 = 131
Public Const KeyF8 = 10
Public Const KeyF9 = 1
Public Const KeyF10 = 9
Public Const KeyF11 = 120
Public Const KeyF12 = 7
Public Const KeyA = 28
Public Const KeyD = 35
Public Const KeyO = 68
Public Const KeyP = 77
Public Const KeyQ = 21
Public Const KeyS = 27
Public Const KeyW = 29
Public Const KeyX = 34
Public Const KeyZ = 26
' (the rest of the letters, the digits along the top)
Public Const Key0 = 69
Public Const Key1 = 22
Public Const Key2 = 30
Public Const Key3 = 38
Public Const Key4 = 37
Public Const Key5 = 46
Public Const Key6 = 54
Public Const Key7 = 61
Public Const Key8 = 62
Public Const Key9 = 70
Public Const KeyB = 50
Public Const KeyC = 33
Public Const KeyE = 36
Public Const KeyF = 43
Public Const KeyG = 52
Public Const KeyH = 51
Public Const KeyI = 67
Public Const KeyJ = 59
Public Const KeyK = 66
Public Const KeyL = 75
Public Const KeyM = 58
Public Const KeyN = 49
Public Const KeyR = 45
Public Const KeyT = 44
Public Const KeyU = 60
Public Const KeyV = 42
Public Const KeyY = 53

' ---- Joystick bits
Public Const JoyUp = 1
Public Const JoyDown = 2
Public Const JoyLeft = 4
Public Const JoyRight = 8
Public Const JoyFire2 = 16        ' (never set here: one fire button)
Public Const JoyFire1 = 32

' Down(key): True (-1) while that key is held down, else False (0; also for a number not 0-255)
Public Function Down(ByVal key As Integer) As Integer
#asm
            pop hl
            ld e, (hl)
            inc hl
            ld d, (hl)
            ex de, hl
            jp zl_kdown
#endasm
End Function

' Joystick(n): JoyUp + JoyDown + JoyLeft + JoyRight + JoyFire1, the ones held (0 = none):
' the cursor keys, fire = Space. n is not looked at (a SNES pad on the user port: not yet)
Public Function Joystick(ByVal n As Integer) As Integer
#asm
            pop hl
            jp zl_kjoy
#endasm
End Function
