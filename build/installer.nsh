; Installe le pilote PawnIO s'il manque.
; LibreHardwareMonitor (CPU, ventilateurs carte mère) et OpenRGB (SMBus) en ont besoin.
; L'installateur officiel est livré dans resources\vendor\pawnio (voir extraResources).
; PawnIO est partagé avec d'autres logiciels : on ne le désinstalle jamais.

!macro customInstall
  ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\PawnIO" "ImagePath"
  ${If} $0 == ""
    ${If} ${FileExists} "$INSTDIR\resources\vendor\pawnio\PawnIO_setup.exe"
      DetailPrint "Installation du pilote PawnIO..."
      ExecWait '"$INSTDIR\resources\vendor\pawnio\PawnIO_setup.exe" -install -silent' $1
      ${If} $1 == 0
        DetailPrint "PawnIO installé."
      ${ElseIf} $1 == 3010
        DetailPrint "PawnIO installé (redémarrage nécessaire)."
        SetRebootFlag true
      ${Else}
        DetailPrint "Échec de l'installation de PawnIO (code $1)."
        MessageBox MB_OK|MB_ICONEXCLAMATION "Le pilote PawnIO n'a pas pu être installé (code $1).$\r$\nSans lui, la température du CPU et les ventilateurs de la carte mère ne seront pas détectés.$\r$\nInstallez-le depuis https://pawnio.eu puis relancez Light/Fan Control." /SD IDOK
      ${EndIf}
    ${EndIf}
  ${Else}
    DetailPrint "PawnIO déjà installé."
  ${EndIf}
!macroend
