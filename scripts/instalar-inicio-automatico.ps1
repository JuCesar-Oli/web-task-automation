# Faz o sistema iniciar sozinho quando você entra no Windows (sem janela).
# Uso:  powershell -ExecutionPolicy Bypass -File scripts\instalar-inicio-automatico.ps1
# Para remover: scripts\remover-inicio-automatico.ps1
#
# Por que "ao entrar no Windows" e não "ao ligar o PC"? O navegador precisa de
# uma sessão de usuário aberta para aparecer (login manual, modo visível).

$ErrorActionPreference = 'Stop'
$nome = 'AutomacaoTarefa'
$projeto = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $PSScriptRoot 'iniciar-oculto.vbs'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js não encontrado no PATH.' }

$acao = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`"" -WorkingDirectory $projeto
$gatilho = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$gatilho.Delay = 'PT30S'   # espera 30s depois do login (rede e Windows terminarem de subir)
$config = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -StartWhenAvailable
$quem = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $nome -Action $acao -Trigger $gatilho -Settings $config -Principal $quem `
  -Description 'Automações agendadas (Node + Playwright). Painel: http://127.0.0.1:3210' -Force | Out-Null

Write-Host "OK: a tarefa '$nome' foi criada. O sistema vai iniciar 30s depois de você entrar no Windows."
Write-Host "Para iniciar agora sem reiniciar o PC:  Start-ScheduledTask -TaskName $nome"
