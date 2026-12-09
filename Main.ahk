#Requires AutoHotkey v2.0+
#UseHook
#SingleInstance Force
#MaxThreadsPerHotkey 1
SetKeyDelay -1, -1
SetMouseDelay -1

;==================================================
; GLOBAL STATE
;==================================================

global scrollMode := false
global toggle := false
global clicking := false
global interval := 120
global splitGui := 0

;==================================================
; WINDOWS SOUND SYSTEM
;==================================================

PlayWinSound(type := "ok") {
    static last := Map()
    now := A_TickCount

    if last.Has(type) && (now - last[type] < 150)
        return

    last[type] := now

    switch type {
        case "on":    SoundPlay "*64"
        case "off":   SoundPlay "*16"
        case "click": SoundPlay "*65"
        case "warn":  SoundPlay "*48"
        default:      SoundPlay "*64"
    }
}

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
; Hotkey: Ctrl + Alt + Space
;==================================================

^!Space::{
    isTopmost := !!(WinGetExStyle("A") & 0x8)
    WinSetAlwaysOnTop(-1, "A")
    PlayWinSound(isTopmost ? "off" : "on")
}

;==================================================
; AUTOCLICKER
; Hotkey: F20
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
; Pause = faster; Ctrl + Break = slower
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
; TEXT SPLITTER PANEL (Ctrl + Alt + S)
;==================================================

^!s::{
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
    A_Clipboard := old

    maxChars := 40000
    totalChars := StrLen(fullText)

    global splitGui
    if IsObject(splitGui)
        try splitGui.Destroy()

    splitGui := Gui("+AlwaysOnTop", "Text Splitter Panel")
    splitGui.SetFont("s10", "Segoe UI")
    splitGui.Add("Text", "w300", "Click a button to copy that part:")

    startPos := 1
    partNum := 1

    while (startPos <= totalChars) {
        remainingChars := totalChars - startPos + 1
        chunkSize := Min(maxChars, remainingChars)
        chunkText := SubStr(fullText, startPos, chunkSize)

        ; Prefer the last newline within the limit.
        ; If there isn't one, split at the character limit.
        if (chunkSize < remainingChars || remainingChars > maxChars) {
            lastBreak := InStr(chunkText, "`n", false, -1)
            if lastBreak
                chunkSize := lastBreak
        }

        chunkText := SubStr(fullText, startPos, chunkSize)
        startPos += chunkSize

        preview := StrReplace(SubStr(chunkText, 1, 25), "`n", " ")
        if (StrLen(chunkText) > 25)
            preview .= "..."

        btn := splitGui.Add("Button", "w300 y+5", "Part " partNum " (" StrLen(chunkText) " chars): " preview)
        btn.OnEvent("Click", CopyPart.Bind(chunkText, partNum))

        partNum += 1
    }

    splitGui.Show()
}

CopyPart(textToCopy, partNum, *) {
    PlayWinSound("click")
    A_Clipboard := textToCopy
    ToolTip("Copied Part " partNum "!")
    SetTimer(() => ToolTip(), -1500)
}
