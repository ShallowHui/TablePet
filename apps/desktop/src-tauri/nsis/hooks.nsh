!macro NSIS_HOOK_POSTUNINSTALL
  ; Bug fix: TablePet stores user preferences (`tablepet.json`) and WebView2 runtime cache
  ; inside `$INSTDIR\data` rather than `%APPDATA%/%LOCALAPPDATA%`. When the user checks
  ; "Delete application data" during a non-update uninstall, clean up `$INSTDIR\data` and
  ; remove `$INSTDIR` only if empty so no residual folder remains without risking unrelated files.
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    RMDir /r "$INSTDIR\data"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
