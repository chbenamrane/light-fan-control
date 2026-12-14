; LibreHardwareMonitor (CPU, ventilateurs carte mère) et OpenRGB (SMBus) ont besoin du pilote PawnIO.
; La version officielle de PawnIO est propriétaire et ne peut pas être redistribuée avec OpenRGB (GPL) :
; on ne la livre donc pas, on indique seulement où la télécharger.
; https://github.com/namazso/PawnIO.Modules/issues/165

!macro customInstall
  ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\PawnIO" "ImagePath"
  ${If} $0 == ""
    MessageBox MB_OK|MB_ICONINFORMATION "Le pilote PawnIO n'est pas installé.$\r$\nSans lui, la température du CPU et les ventilateurs de la carte mère ne seront pas détectés.$\r$\nTéléchargez-le sur https://pawnio.eu puis relancez Light/Fan Control." /SD IDOK
  ${EndIf}
!macroend
