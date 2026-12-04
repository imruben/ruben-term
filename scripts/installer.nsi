; ruben-term's Windows installer. Built by the release workflow:
;   makensis /DVERSION=1.2.3 scripts\installer.nsi  →  build\bin\ruben-term-1.2.3-setup.exe
; Paths are relative to this file (makensis works from its folder). The pictures are
; drawn by scripts/installer-art.py.
;
; It installs for the current user only (%LOCALAPPDATA%\Programs\ruben-term, no admin
; prompt), in English or Spanish (whichever Windows uses), with a Start menu shortcut,
; an optional desktop one, and an entry in Settings → Apps to uninstall it.
; The app updates itself by running it as `setup.exe /S /relaunch`: no window, it waits
; for ruben-term to close, installs (keeping the choices made the first time), and opens
; it again.

Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "Sections.nsh"
!include "LogicLib.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ruben-term"
!define REPO_URL "https://github.com/imruben/ruben-term"

Name "ruben-term"
Caption "ruben-term ${VERSION}"
OutFile "..\build\bin\ruben-term-${VERSION}-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\ruben-term"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "ruben-term ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "ruben-term"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "ruben-term installer"
VIAddVersionKey "LegalCopyright" "Ruben"

; ── look: dark, in the app's colours ───────────────────────────────
!define MUI_ICON "..\build\windows\icon.ico"
!define MUI_UNICON "..\build\windows\icon.ico"
!define MUI_BGCOLOR "0F1012"
!define MUI_TEXTCOLOR "D4D7DD"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "..\build\windows\installer-header.bmp"
!define MUI_HEADERIMAGE_BITMAP_STRETCH "AspectFitHeight"
!define MUI_WELCOMEFINISHPAGE_BITMAP "..\build\windows\installer-side.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "..\build\windows\installer-side.bmp"
!define MUI_ABORTWARNING
!define MUI_UNABORTWARNING
!define MUI_COMPONENTSPAGE_NODESC

; ── pages ──────────────────────────────────────────────────────────
!define MUI_WELCOMEPAGE_TITLE "$(WELCOME_TITLE)"
!define MUI_WELCOMEPAGE_TEXT "$(WELCOME_TEXT)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "$(FINISH_TITLE)"
!define MUI_FINISHPAGE_TEXT "$(FINISH_TEXT)"
!define MUI_FINISHPAGE_RUN "$INSTDIR\ruben-term.exe"
!define MUI_FINISHPAGE_RUN_TEXT "$(FINISH_RUN)"
!define MUI_FINISHPAGE_LINK "$(FINISH_LINK)"
!define MUI_FINISHPAGE_LINK_LOCATION "${REPO_URL}"
!define MUI_FINISHPAGE_LINK_COLOR "E6B450"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_COMPONENTS
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Spanish"

; ── texts ──────────────────────────────────────────────────────────
LangString WELCOME_TITLE ${LANG_ENGLISH} "Welcome to ruben-term ${VERSION}"
LangString WELCOME_TITLE ${LANG_SPANISH} "Te damos la bienvenida a ruben-term ${VERSION}"
LangString WELCOME_TEXT ${LANG_ENGLISH} "A fast terminal for developers: tabs and splits, your WSL distros, ports, SSH hosts and projects at hand.$\r$\n$\r$\nIt installs for you only, so no administrator rights are needed.$\r$\n$\r$\nClick Next to continue."
LangString WELCOME_TEXT ${LANG_SPANISH} "Un terminal rápido para desarrollar: pestañas y paneles, tus distros de WSL, puertos, hosts SSH y proyectos a mano.$\r$\n$\r$\nSe instala solo para ti, así que no hacen falta permisos de administrador.$\r$\n$\r$\nPulsa Siguiente para continuar."
LangString FINISH_TITLE ${LANG_ENGLISH} "ruben-term is ready"
LangString FINISH_TITLE ${LANG_SPANISH} "ruben-term está listo"
LangString FINISH_TEXT ${LANG_ENGLISH} "ruben-term ${VERSION} is installed. It updates itself: when a new version is out, a button in the top bar installs it."
LangString FINISH_TEXT ${LANG_SPANISH} "ruben-term ${VERSION} está instalado. Se actualiza solo: cuando sale una versión nueva, un botón en la barra de arriba la instala."
LangString FINISH_RUN ${LANG_ENGLISH} "Open ruben-term"
LangString FINISH_RUN ${LANG_SPANISH} "Abrir ruben-term"
LangString FINISH_LINK ${LANG_ENGLISH} "ruben-term on GitHub"
LangString FINISH_LINK ${LANG_SPANISH} "ruben-term en GitHub"
LangString SEC_APP ${LANG_ENGLISH} "ruben-term (required)"
LangString SEC_APP ${LANG_SPANISH} "ruben-term (necesario)"
LangString SEC_START ${LANG_ENGLISH} "Start menu shortcut"
LangString SEC_START ${LANG_SPANISH} "Acceso directo en el menú Inicio"
LangString SEC_DESKTOP ${LANG_ENGLISH} "Desktop shortcut"
LangString SEC_DESKTOP ${LANG_SPANISH} "Acceso directo en el escritorio"
LangString UNSEC_APP ${LANG_ENGLISH} "ruben-term"
LangString UNSEC_APP ${LANG_SPANISH} "ruben-term"
LangString UNSEC_SETTINGS ${LANG_ENGLISH} "My settings and saved tabs"
LangString UNSEC_SETTINGS ${LANG_SPANISH} "Mi configuración y pestañas guardadas"
LangString APP_OPEN ${LANG_ENGLISH} "ruben-term is open. Close it and click Retry."
LangString APP_OPEN ${LANG_SPANISH} "ruben-term está abierto. Ciérralo y pulsa Reintentar."

; ruben-term.exe cannot be replaced while it runs. When updating, the app quits right
; after starting this, so wait a little; after ~10 s, ask (silent: give up).
!macro WAIT_FOR_APP UN
Function ${UN}WaitForApp
  StrCpy $1 0
  loop:
    IfFileExists "$INSTDIR\ruben-term.exe" 0 done
    ClearErrors
    FileOpen $0 "$INSTDIR\ruben-term.exe" a
    IfErrors 0 free
    IntOp $1 $1 + 1
    IntCmp $1 20 ask 0 ask
    Sleep 500
    Goto loop
  ask:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(APP_OPEN)" /SD IDCANCEL IDRETRY retry
    Abort
  retry:
    StrCpy $1 0
    Goto loop
  free:
    FileClose $0
  done:
FunctionEnd
!macroend
!insertmacro WAIT_FOR_APP ""
!insertmacro WAIT_FOR_APP "un."

; ── install ────────────────────────────────────────────────────────
Section "$(SEC_APP)" SEC_APP_ID
  SectionIn RO
  Call WaitForApp
  SetOutPath "$INSTDIR"
  File "..\build\bin\ruben-term.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "ruben-term"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Ruben"
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "${REPO_URL}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\ruben-term.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

; the shortcuts (and the relaunch below) start in your home folder
Section "$(SEC_START)" SEC_START_ID
  SetOutPath "$PROFILE"
  CreateShortcut "$SMPROGRAMS\ruben-term.lnk" "$INSTDIR\ruben-term.exe"
SectionEnd

Section "$(SEC_DESKTOP)" SEC_DESKTOP_ID
  SetOutPath "$PROFILE"
  CreateShortcut "$DESKTOP\ruben-term.lnk" "$INSTDIR\ruben-term.exe"
SectionEnd

; Remembers the choices for the next update, removes the shortcuts left unticked, and
; reopens the app when it asked for it.
Section "-finish"
  ${If} ${SectionIsSelected} ${SEC_START_ID}
    WriteRegDWORD HKCU "${UNINST_KEY}" "StartMenuShortcut" 1
  ${Else}
    WriteRegDWORD HKCU "${UNINST_KEY}" "StartMenuShortcut" 0
    Delete "$SMPROGRAMS\ruben-term.lnk"
  ${EndIf}
  ${If} ${SectionIsSelected} ${SEC_DESKTOP_ID}
    WriteRegDWORD HKCU "${UNINST_KEY}" "DesktopShortcut" 1
  ${Else}
    WriteRegDWORD HKCU "${UNINST_KEY}" "DesktopShortcut" 0
    Delete "$DESKTOP\ruben-term.lnk"
  ${EndIf}

  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/relaunch" $R1
  ${IfNot} ${Errors}
    SetOutPath "$PROFILE"
    Exec '"$INSTDIR\ruben-term.exe"'
  ${EndIf}
SectionEnd

; An update (or a second install) starts with what was chosen the first time.
Function .onInit
  ClearErrors
  ReadRegDWORD $0 HKCU "${UNINST_KEY}" "StartMenuShortcut"
  ${IfNot} ${Errors}
  ${AndIf} $0 == 0
    !insertmacro UnselectSection ${SEC_START_ID}
  ${EndIf}
  ClearErrors
  ReadRegDWORD $0 HKCU "${UNINST_KEY}" "DesktopShortcut"
  ${If} ${Errors}
    ; installed by a version that had no desktop shortcut: do not add one now
    ReadRegStr $0 HKCU "${UNINST_KEY}" "InstallLocation"
    ${If} $0 != ""
      !insertmacro UnselectSection ${SEC_DESKTOP_ID}
    ${EndIf}
  ${ElseIf} $0 == 0
    !insertmacro UnselectSection ${SEC_DESKTOP_ID}
  ${EndIf}
FunctionEnd

; ── uninstall ──────────────────────────────────────────────────────
Section "un.$(UNSEC_APP)" UNSEC_APP_ID
  SectionIn RO
  Call un.WaitForApp
  Delete "$INSTDIR\ruben-term.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\ruben-term.lnk"
  Delete "$DESKTOP\ruben-term.lnk"
  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd

; Unticked by default: your settings (%AppData%\ruben-term) are kept, and the shell
; files inside WSL always are.
Section /o "un.$(UNSEC_SETTINGS)" UNSEC_SETTINGS_ID
  RMDir /r "$APPDATA\ruben-term"
SectionEnd
