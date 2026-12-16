@echo off
rem Haul's PC setup for the PC or NAS library (#67). The page saves this file as haul-setup.cmd or haul-undo.cmd
rem (haul-configurar.cmd or haul-deshacer.cmd in Spanish), and the name picks what it does and its language.
rem These lines run the PowerShell below #ps1 as admin. Read it before you run it: it changes only what it prints.
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$f = '%~f0'; $s = Get-Content -LiteralPath $f -Raw -Encoding UTF8; Invoke-Expression ($s -split '(?m)^#ps1\r?$', 2)[1]"
pause
exit /b
#ps1
$ErrorActionPreference = 'Stop'
$name = [IO.Path]::GetFileNameWithoutExtension($f)
$es = $name -match 'configurar|deshacer'
function Say($en, $sp) { if ($es) { Write-Host $sp } else { Write-Host $en } }

# Setup makes these, and undo removes them only when they carry $made, so a share or user of the same name
# that someone made by hand stays.
$user = 'haul'
$share = 'haul'
$rule = 'Haul file sharing'
$made = 'Made by Haul setup'
$hidden = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'

if ($name -match 'undo|deshacer') {
  $old = Get-SmbShare -Name $share -ErrorAction SilentlyContinue
  if ($old -and $old.Description -eq $made) {
    Remove-SmbShare -Name $share -Force
    Say "Stopped sharing $($old.Path). The folder and its games stay." "Se dejó de compartir $($old.Path). La carpeta y sus juegos se quedan."
  }
  $account = Get-LocalUser -Name $user -ErrorAction SilentlyContinue
  if ($account -and $account.Description -eq $made) {
    Remove-LocalUser -Name $user
    Remove-ItemProperty -Path $hidden -Name $user -ErrorAction SilentlyContinue
    Say "Removed the user $user." "Se quitó el usuario $user."
  }
  if (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $rule
    Say "Removed the firewall rule $rule." "Se quitó la regla del firewall $rule."
  }
  Say 'Done. The network stays Private.' 'Listo. La red se queda como Privada.'
  return
}

$folder = Read-Host $(if ($es) { 'Carpeta para tus juegos [C:\Haul Library]' } else { 'Folder for your games [C:\Haul Library]' })
if (-not $folder) { $folder = 'C:\Haul Library' }
$folder = (New-Item -ItemType Directory -Force -Path $folder).FullName.TrimEnd('\')
$account = Get-LocalUser -Name $user -ErrorAction SilentlyContinue
if ($account -and $account.Description -ne $made) {
  Say "This PC already has a user called $user that Haul didn't make, so Haul leaves it alone." "Este PC ya tiene un usuario $user que Haul no creó, así que Haul no lo toca."
  return
}
$old = Get-SmbShare -Name $share -ErrorAction SilentlyContinue
if ($old -and $old.Path.TrimEnd('\') -ne $folder) {
  Say "A share called $share already shares $($old.Path). Run haul-undo.cmd, or remove that share, then run this again." "Ya hay una carpeta compartida $share para $($old.Path). Ejecuta haul-deshacer.cmd o quita esa carpeta compartida, y vuelve a ejecutar esto."
  return
}

# Letters and numbers only, without look-alikes, so it's easy to type with a controller. 16 of them, with a
# lowercase, an uppercase and a number for Windows' password rules.
$chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 16
do {
  $random.GetBytes($bytes)
  $pass = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
} until ($pass -cmatch '[a-z]' -and $pass -cmatch '[A-Z]' -and $pass -match '[0-9]')
$secure = ConvertTo-SecureString $pass -AsPlainText -Force

if ($account) {
  Set-LocalUser -Name $user -Password $secure -PasswordNeverExpires $true
  Say "Gave the user $user a new password." "Se le dio una contraseña nueva al usuario $user."
} else {
  New-LocalUser -Name $user -Password $secure -PasswordNeverExpires -UserMayNotChangePassword -Description $made | Out-Null
  Say "Made the user $user." "Se creó el usuario $user."
}
# The built-in Users group (by its SID, the same in every Windows language), which may sign in over the network.
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user -ErrorAction SilentlyContinue
# Kept off the Windows sign-in screen.
if (-not (Test-Path $hidden)) { New-Item -Path $hidden -Force | Out-Null }
New-ItemProperty -Path $hidden -Name $user -Value 0 -PropertyType DWord -Force | Out-Null

icacls $folder /grant "${user}:(OI)(CI)M" | Out-Null
if ($old) {
  Grant-SmbShareAccess -Name $share -AccountName $user -AccessRight Change -Force | Out-Null
} else {
  New-SmbShare -Name $share -Path $folder -ChangeAccess $user -Description $made | Out-Null
}
Say "Shared $folder as $share, for $user only." "Se compartió $folder como $share, solo para $user."

Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public' | ForEach-Object {
  Set-NetConnectionProfile -InterfaceIndex $_.InterfaceIndex -NetworkCategory Private
  Say "The network $($_.Name) was Public. It's Private now, so the console can reach this PC." "La red $($_.Name) era Pública. Ahora es Privada, para que la consola llegue a este PC."
}
if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort 445 -Profile Private -RemoteAddress LocalSubnet -Action Allow | Out-Null
  Say "Let devices on this network reach file sharing (port 445)." "Se dejó a los dispositivos de esta red llegar a compartir archivos (puerto 445)."
}

$address = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | ForEach-Object { $_.IPv4Address.IPAddress } | Select-Object -First 1
Write-Host ''
Say 'Type these into Haul:' 'Escribe esto en Haul:'
$labels = if ($es) { 'Dirección', 'Carpeta compartida', 'Usuario', 'Contraseña' } else { 'Address', 'Share', 'User', 'Password' }
$values = $address, $share, $user, $pass
for ($i = 0; $i -lt 4; $i++) { Write-Host ('  {0,-20} {1}' -f $labels[$i], $values[$i]) -ForegroundColor Black -BackgroundColor Yellow }
Write-Host ''
