# Desfaz o início automático e para o sistema se estiver rodando pela tarefa.
$nome = 'AutomacaoTarefa'
if (Get-ScheduledTask -TaskName $nome -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $nome -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $nome -Confirm:$false
  Write-Host "OK: início automático removido."
} else {
  Write-Host "A tarefa '$nome' não existe. Nada a fazer."
}
