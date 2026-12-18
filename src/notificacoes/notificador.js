// Notificador com "caixa de saída" no banco:
// toda mensagem é gravada primeiro e só apagada depois de enviada com sucesso.
// Se a internet ou o Telegram estiverem fora, ela fica esperando e é reenviada
// depois (intervalos crescentes), inclusive se o PC reiniciar no meio.
//
// O envio de verdade é uma função recebida de fora (enviar), assim dá para
// trocar o Telegram por outro canal ou por um falso nos testes.
export function criarNotificador({
  db, enviar, destinos, relogio = () => new Date(), intervaloMs = 15_000,
  maxTentativas = 30, log = () => {},
}) {
  const sql = {
    inserir: db.prepare('INSERT INTO notificacoes_pendentes (destino, texto, foto, proxima_tentativa) VALUES (?, ?, ?, ?)'),
    prontas: db.prepare('SELECT * FROM notificacoes_pendentes WHERE proxima_tentativa <= ? ORDER BY id LIMIT 20'),
    apagar: db.prepare('DELETE FROM notificacoes_pendentes WHERE id = ?'),
    adiar: db.prepare('UPDATE notificacoes_pendentes SET tentativas = ?, proxima_tentativa = ?, ultimo_erro = ? WHERE id = ?'),
    contar: db.prepare('SELECT COUNT(*) AS n FROM notificacoes_pendentes'),
  };
  let timer = null;
  let ocupado = false;
  let deNovo = false;

  async function processar() {
    if (ocupado) { deNovo = true; return; }
    ocupado = true;
    try {
      do {
        deNovo = false;
        for (const n of sql.prontas.all(relogio().toISOString())) {
          try {
            await enviar({ destino: n.destino, texto: n.texto, foto: n.foto });
            sql.apagar.run(n.id);
          } catch (e) {
            const tentativas = n.tentativas + 1;
            if (e.permanente || tentativas >= maxTentativas) {
              // Erro que repetir não resolve (ex.: chat inexistente) ou já tentou demais.
              sql.apagar.run(n.id);
              log(`Notificação descartada após ${tentativas} tentativa(s): ${e.message}`);
              continue;
            }
            // 15s, 30s, 1min, 2min... até 30 min.
            const espera = Math.min(30 * 60_000, 15_000 * 2 ** (tentativas - 1));
            sql.adiar.run(tentativas, new Date(relogio().getTime() + espera).toISOString(), String(e.message).slice(0, 300), n.id);
            log(`Falha ao enviar notificação (tentativa ${tentativas}): ${e.message}`);
            break; // provavelmente sem internet: não adianta tentar as outras agora (e mantém a ordem)
          }
        }
      } while (deNovo);
    } finally {
      ocupado = false;
    }
  }

  return {
    // Grava a mensagem para cada destino e tenta enviar já.
    avisar(texto, { foto = null } = {}) {
      const agora = relogio().toISOString();
      for (const d of destinos) sql.inserir.run(String(d), texto, foto, agora);
      return processar();
    },
    processar,
    pendentes: () => sql.contar.get().n,
    iniciar() {
      if (timer) return;
      processar();
      timer = setInterval(() => processar().catch(() => {}), intervaloMs);
    },
    parar() { clearInterval(timer); timer = null; },
  };
}
