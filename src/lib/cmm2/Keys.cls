' Keys - the keyboard as keys held down. NTC platform class: Colour Maximite 2
'
' Inkey / Inkey$ give characters typed; Keys tells whether a key is held down right now - for
' games: several at once (the firmware reports up to six), held keys, no auto repeat. It asks
' the firmware (what MMBasic's KEYDOWN gives).
' Key numbers are MMBasic's codes: a character's own code (a letter either case), 128-131 the
' arrows. Shift and Control are not keys there but bits: their constants are 256 + the bits.
'   If Keys.Down(Keys.KeyLeft) Then x = x - 1
Option Explicit

' ---- key numbers
Public Const KeyEsc = 27
Public Const Key1 = 49
Public Const Key2 = 50
Public Const Key3 = 51
Public Const Key4 = 52
Public Const Key5 = 53
Public Const Key6 = 54
Public Const Key7 = 55
Public Const Key8 = 56
Public Const Key9 = 57
Public Const Key0 = 48
Public Const KeyDel = 127
Public Const KeyTab = 9
Public Const KeyQ = 113
Public Const KeyW = 119
Public Const KeyE = 101
Public Const KeyR = 114
Public Const KeyT = 116
Public Const KeyY = 121
Public Const KeyU = 117
Public Const KeyI = 105
Public Const KeyO = 111
Public Const KeyP = 112
Public Const KeyEnter = 13        ' Return
Public Const KeyReturn = 13
Public Const KeyA = 97
Public Const KeyS = 115
Public Const KeyD = 100
Public Const KeyF = 102
Public Const KeyG = 103
Public Const KeyH = 104
Public Const KeyJ = 106
Public Const KeyK = 107
Public Const KeyL = 108
Public Const KeyZ = 122
Public Const KeyX = 120
Public Const KeyC = 99
Public Const KeyV = 118
Public Const KeyB = 98
Public Const KeyN = 110
Public Const KeyM = 109
Public Const KeySpace = 32
Public Const KeyUp = 128
Public Const KeyDown = 129
Public Const KeyLeft = 130
Public Const KeyRight = 131
Public Const KeyControl = 290     ' 256 + 2 (left Ctrl) + 32 (right Ctrl)
Public Const KeyShift = 392       ' 256 + 8 (left Shift) + 128 (right Shift)
Public Const KeyCaps = 392        ' Shift
Public Const KeySymbol = 290      ' Ctrl
Public Const KeyCopy = 290        ' (no Copy: Ctrl)
' ---- Joystick() bits (the same as NTC's other machines)
Public Const JoyUp = 1
Public Const JoyDown = 2
Public Const JoyLeft = 4
Public Const JoyRight = 8
Public Const JoyFire2 = 16
Public Const JoyFire1 = 32

' Down(key): True while the key is held
Public Function Down(ByVal key As Integer) As Integer
#asm
            POP r4
            ldrh r0, [r4]
            bl ntc_cm_keydown
            POP r5
            strh r0, [r5]
#endasm
End Function

' Joystick(n): the game pads are not read yet - 0
Public Function Joystick(ByVal n As Integer) As Integer
    Joystick = 0
End Function
