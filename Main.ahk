#Requires AutoHotkey v2.0+
#UseHook
#SingleInstance Force
#MaxThreadsPerHotkey 1
SetKeyDelay -1, -1
SetMouseDelay -1

;==================================================
; GLOBAL STATE
;==================================================

global tab1Mode := false
global scrollMode := false
global toggle := false
global clicking := false
global interval := 120

;==================================================
; WINDOWS SOUND SYSTEM
;==================================================

PlayWinSound(type := "ok") {
    static last := 0

    if (A_TickCount - last < 150)
        return

    last := A_TickCount

    switch type {
        case "on":    SoundPlay "*64"
        case "off":   SoundPlay "*16"
        case "click": SoundPlay "*65"
        case "warn":  SoundPlay "*48"
        default:      SoundPlay "*64"
    }
}

;==================================================
; BASIC HOTKEYS
;==================================================

^+F23::Send("^+{F12}")
Media_Next::Send("^+{F11}")
Media_Prev::Send("^+{F10}")
AppsKey::Click("Right")
^+F24::Click("Middle")

;==================================================
; NUMLOCK CONDITIONAL KEYS
;==================================================

#HotIf !GetKeyState("NumLock","T")

NumpadMult::{
    PlayWinSound("click")

    Send("{F14}")
    Send("^a")
    Sleep(300)

    Send("^+{F23}")
    Send("{Media_Play_Pause}")

    Sleep(200)
    Send("{End}")
}

NumpadAdd::{
    global scrollMode

    scrollMode := !scrollMode
    PlayWinSound(scrollMode ? "on" : "off")

    SetTimer(ScrollPage, 0)

    if scrollMode
        SetTimer(ScrollPage, 83)
}

#HotIf

ScrollPage() {
    global scrollMode

    if !scrollMode {
        SetTimer(ScrollPage, 0)
        return
    }

    if GetKeyState("NumLock","T") {
        scrollMode := false
        SetTimer(ScrollPage, 0)
        return
    }

    Send("{PgDn}")
}

;==================================================
; ALWAYS ON TOP
;==================================================

^Space::{
    WinSetAlwaysOnTop(-1, "A")
    PlayWinSound("on")
}

;==================================================
; TAB MODE
;==================================================

Insert::{
    static debounce := false

    if debounce
        return

    debounce := true
    SetTimer(() => debounce := false, -150)

    global tab1Mode

    tab1Mode := !tab1Mode
    PlayWinSound(tab1Mode ? "on" : "off")

    SetTimer(Tab1Routine, 0)

    if tab1Mode {
        Tab1Routine()
        SetTimer(Tab1Routine, 480000)
    }
}

Tab1Routine() {
    static busy := false

    if busy
        return

    busy := true

    Send("^1")
    Sleep(120)

    Send("{F14}")
    Sleep(120)

    Send("^{Tab}")

    busy := false
}

;==================================================
; AUTOCLICKER
;==================================================

F20::{
    static debounce := false

    if debounce
        return

    debounce := true
    SetTimer(() => debounce := false, -150)

    global toggle, clicking, interval

    toggle := !toggle

    if toggle
        interval := 120

    PlayWinSound(toggle ? "on" : "off")

    if !toggle {
        clicking := false
        SetTimer(ClickLoop, 0)
    }
}

~LButton::{
    global toggle, clicking, interval

    if !toggle
        return

    clicking := true

    SetTimer(ClickLoop, 0)
    SetTimer(ClickLoop, interval)
}

~LButton Up::{
    global clicking

    if GetKeyState("LButton","P")
        return

    clicking := false
    SetTimer(ClickLoop, 0)
}

ClickLoop() {
    global clicking, toggle

    if !toggle || !GetKeyState("LButton","P") {
        clicking := false
        SetTimer(ClickLoop, 0)
        return
    }

    SendEvent("{Click}")
}

;==================================================
; SPEED CONTROL
;==================================================

Pause::{
    global toggle, interval

    if !toggle
        return

    interval := Max(20, interval - 10)

    SetTimer(ClickLoop, 0)

    if clicking
        SetTimer(ClickLoop, interval)

    PlayWinSound("click")
}

CtrlBreak::{
    global toggle, interval

    if !toggle
        return

    interval := Min(300, interval + 10)

    SetTimer(ClickLoop, 0)

    if clicking
        SetTimer(ClickLoop, interval)

    PlayWinSound("warn")
}

;==================================================
; VOLUME
;==================================================

F16::SoundSetVolume(50)
F18::SoundSetVolume(100)

;==================================================
; TEXT SPLITTER PANEL (Ctrl + Shift + S)
;==================================================

^+s:: {
    PlayWinSound("click")
    
    old := A_Clipboard
    A_Clipboard := ""
    Send("^c")
    
    if !ClipWait(1) {
        A_Clipboard := old
        PlayWinSound("warn")
        MsgBox("No text was selected or copied!", "Splitter Error", "Icon!")
        return
    }

    fullText := A_Clipboard

    inputResult := InputBox("Enter the number of parts to divide the text into:", "Text Splitter", "w250 h130", "4")
    if (inputResult.Result = "Cancel" || inputResult.Value = "") {
        A_Clipboard := old
        return
    }

    partsCount := Integer(inputResult.Value)
    if (partsCount < 1) {
        A_Clipboard := old
        return
    }

    arrLines := StrSplit(fullText, "`n", "`r")
    totalLines := arrLines.Length
    
    if (partsCount > totalLines)
        partsCount := totalLines

    linesPerPart := Ceil(totalLines / partsCount)
    
    global splitGui := Gui("+AlwaysOnTop", "Text Splitter Panel")
    splitGui.SetFont("s10", "Segoe UI")
    splitGui.Add("Text", "w300", "Click a button to copy that part:")

    Loop partsCount {
        startIndex := ((A_Index - 1) * linesPerPart) + 1
        if (startIndex > totalLines)
            break

        endIndex := Min(startIndex + linesPerPart - 1, totalLines)
        
        chunkText := ""
        Loop (endIndex - startIndex + 1) {
            chunkText .= arrLines[startIndex + A_Index - 1] . "`r`n"
        }
        chunkText := RTrim(chunkText, "`r`n")

        preview := StrReplace(SubStr(chunkText, 1, 25), "`n", " ")
        if (StrLen(chunkText) > 25)
            preview .= "..."

        btn := splitGui.Add("Button", "w300 y+5", "Part " A_Index ": " preview)
        btn.OnEvent("Click", CopyPart.Bind(chunkText, A_Index))
    }

    splitGui.Show()
}

CopyPart(textToCopy, partNum, *) {
    PlayWinSound("click")
    A_Clipboard := textToCopy
    ToolTip("Copied Part " partNum "!")
    SetTimer () => ToolTip(), -1500
}