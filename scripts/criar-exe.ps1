# Gera AutomacaoTarefa.exe na pasta do projeto e um atalho na Área de Trabalho.
# Uso: npm run criar-exe
$ErrorActionPreference = 'Stop'
$projeto = Split-Path -Parent $PSScriptRoot
$csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework64\v4*\csc.exe" | Select-Object -Last 1
if (-not $csc) { throw 'Compilador C# do .NET Framework não encontrado.' }

$exe = Join-Path $projeto 'AutomacaoTarefa.exe'
$fonte = Join-Path $PSScriptRoot 'abridor\Abridor.cs'
& $csc.FullName /nologo /target:winexe /codepage:65001 /out:"$exe" /reference:System.Windows.Forms.dll "$fonte"
if ($LASTEXITCODE -ne 0) { throw 'A compilação falhou.' }

# Atalho na Área de Trabalho (a pasta Área de Trabalho pode estar dentro do OneDrive).
$area = [Environment]::GetFolderPath('Desktop')
$atalho = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $area 'Automações.lnk'))
$atalho.TargetPath = $exe
$atalho.WorkingDirectory = $projeto
$atalho.Description = 'Abre o painel de automações'
$atalho.IconLocation = "$env:WINDIR\System32\shell32.dll,24"
$atalho.Save()

Write-Host "OK: $exe"
Write-Host "Atalho criado na Área de Trabalho: Automações"
