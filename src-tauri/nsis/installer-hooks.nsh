!macro NSIS_HOOK_PREINSTALL
  ; 실행 파일 이름을 바꾸기 전의 프로세스도 설치 전에 확인한다.
  ${If} ${FileExists} "$INSTDIR\md-viewer.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\md-viewer.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend
