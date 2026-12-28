!define PAPEREAD_STOP_AGENT_SCRIPT "${__FILEDIR__}\stop-installed-agent.ps1"

; Old releases may leave Node workers with loaded sharp DLLs after the UI
; exits. Run before overwriting files; scope cleanup to this installation.
!macro NSIS_HOOK_PREINSTALL
  InitPluginsDir
  Push $0
  Push $1
  File /oname=$PLUGINSDIR\paperead-stop-agent.ps1 "${PAPEREAD_STOP_AGENT_SCRIPT}"
  nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\paperead-stop-agent.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  Pop $1
  DetailPrint "$1"
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Paperead background files are still in use. Please close Paperead and run the installer again." /SD IDOK
    Pop $1
    Pop $0
    Abort
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Tauri NSIS 安装钩子
; 保证安装/升级完成后桌面一定存在应用快捷方式：
; 默认模板只在完成页勾选或静默安装时创建，更新安装（/UPDATE）会跳过。

!macro NSIS_HOOK_POSTINSTALL
  ; 尊重 /NS（不创建快捷方式）显式参数
  ${If} $NoShortcutMode <> 1
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
    !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
  ${EndIf}

  ; 覆盖升级后强制刷新 Windows 图标缓存，
  ; 避免桌面/开始菜单快捷方式仍显示安装前的旧图标（如系统默认文件图标）。
  ExecWait '"$SYSDIR\ie4uinit.exe" -show'
!macroend

; 文献库位于安装目录 data 下；卸载前尽量移回系统默认目录，
; 避免用户数据随安装目录一起被删除。目标已存在时 Rename 会失败，数据保持原位。
!macro NSIS_HOOK_PREUNINSTALL
  Rename "$INSTDIR\data" "$LOCALAPPDATA\paperead-data"
!macroend
