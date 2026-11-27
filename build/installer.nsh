!define CERBERUS_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define CERBERUS_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!define CERBERUS_STARTUP_NAME "Cerberus"
!define CERBERUS_STARTUP_DISABLED "030000000000000000000000"

!macro customInstall
  WriteRegStr HKCU "Software\Classes\CerberusURL" "" "Cerberus URL"
  WriteRegStr HKCU "Software\Classes\CerberusURL" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\CerberusURL\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\CerberusURL\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Cerberus\Capabilities" "ApplicationName" "Cerberus"
  WriteRegStr HKCU "Software\Cerberus\Capabilities" "ApplicationDescription" "Cerberus с отдельными профилями и общими паролями"
  WriteRegStr HKCU "Software\Cerberus\Capabilities" "ApplicationIcon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Cerberus\Capabilities\URLAssociations" "http" "CerberusURL"
  WriteRegStr HKCU "Software\Cerberus\Capabilities\URLAssociations" "https" "CerberusURL"
  WriteRegStr HKCU "Software\RegisteredApplications" "Cerberus" "Software\Cerberus\Capabilities"

  ReadRegStr $R0 HKCU "${CERBERUS_RUN_KEY}" "${CERBERUS_STARTUP_NAME}"
  StrCmp $R0 "" cerberus_startup_new cerberus_startup_existing

  cerberus_startup_new:
    ClearErrors
    WriteRegBin HKCU "${CERBERUS_APPROVED_KEY}" "${CERBERUS_STARTUP_NAME}" "${CERBERUS_STARTUP_DISABLED}"
    IfErrors cerberus_startup_done
    ClearErrors
    WriteRegStr HKCU "${CERBERUS_RUN_KEY}" "${CERBERUS_STARTUP_NAME}" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    IfErrors cerberus_startup_rollback
    Goto cerberus_startup_done

  cerberus_startup_rollback:
    DeleteRegValue HKCU "${CERBERUS_APPROVED_KEY}" "${CERBERUS_STARTUP_NAME}"
    Goto cerberus_startup_done

  cerberus_startup_existing:
    ClearErrors
    WriteRegStr HKCU "${CERBERUS_RUN_KEY}" "${CERBERUS_STARTUP_NAME}" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'

  cerberus_startup_done:
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    StrCpy $R1 "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
    ReadRegStr $R0 HKCU "Software\Classes\CerberusURL\shell\open\command" ""
    StrCmp $R0 $R1 0 cerberus_skip_registration
    DeleteRegKey HKCU "Software\Classes\CerberusURL"

    ReadRegStr $R0 HKCU "Software\RegisteredApplications" "Cerberus"
    StrCmp $R0 "Software\Cerberus\Capabilities" 0 cerberus_skip_capabilities
    DeleteRegValue HKCU "Software\RegisteredApplications" "Cerberus"
    DeleteRegKey HKCU "Software\Cerberus\Capabilities"
    cerberus_skip_capabilities:
    cerberus_skip_registration:

    StrCpy $R1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    ReadRegStr $R0 HKCU "${CERBERUS_RUN_KEY}" "${CERBERUS_STARTUP_NAME}"
    StrCmp $R0 $R1 cerberus_delete_startup cerberus_check_bare_startup

    cerberus_check_bare_startup:
      StrCpy $R1 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      StrCmp $R0 $R1 cerberus_delete_startup cerberus_skip_startup

    cerberus_delete_startup:
      DeleteRegValue HKCU "${CERBERUS_RUN_KEY}" "${CERBERUS_STARTUP_NAME}"
      DeleteRegValue HKCU "${CERBERUS_APPROVED_KEY}" "${CERBERUS_STARTUP_NAME}"
    cerberus_skip_startup:

    StrCpy $R9 "0"
    ${GetParameters} $R8
    ClearErrors
    ${GetOptions} $R8 "--delete-app-data" $R7
    ${ifNot} ${Errors}
      StrCpy $R9 "1"
    ${else}
      ${ifNot} ${Silent}
        MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "Удалить данные браузера Cerberus?$\r$\n$\r$\nПрофили, история, закладки, пароли и расширения находятся в папке $LOCALAPPDATA\Cerberus.$\r$\n$\r$\nВыберите Да, чтобы удалить данные без возможности восстановления.$\r$\nВыберите Нет, чтобы сохранить данные для повторной установки.$\r$\n$\r$\nПеред удалением данных рекомендуется создать резервную копию папки." IDNO cerberus_keep_data
        StrCpy $R9 "1"
      ${endIf}
    ${endIf}
    ${if} $R9 == "1"
      RMDir /r "$LOCALAPPDATA\Cerberus"
      RMDir /r "$APPDATA\Cerberus"
    ${endIf}
    cerberus_keep_data:
  ${endIf}
!macroend
