; Register once per Windows user. Updates preserve a disabled or removed shortcut.
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" "StartupConfigured"
  ${If} $0 != "1"
  ${AndIf} $NoShortcutMode <> 1
    ClearErrors
    CreateDirectory "$SMSTARTUP"
    CreateShortcut "$SMSTARTUP\AlgoD - ${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "--background"
    ${If} ${Errors}
      DetailPrint "Could not create the Windows startup shortcut."
      ClearErrors
    ${Else}
      WriteRegStr SHCTX "${MANUPRODUCTKEY}" "StartupConfigured" "1"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "StartupConfigured"
    !insertmacro IsShortcutTarget "$SMSTARTUP\AlgoD - ${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      Delete "$SMSTARTUP\AlgoD - ${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend
