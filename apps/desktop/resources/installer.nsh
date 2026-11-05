!macro customInstall
  WriteRegStr HKCU "Software\Classes\*\shell\Lyra" "" "Send with Lyra"
  WriteRegStr HKCU "Software\Classes\*\shell\Lyra\command" "" '"$INSTDIR\Lyra.exe" "%1"'
!macroend
!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\*\shell\Lyra"
!macroend
