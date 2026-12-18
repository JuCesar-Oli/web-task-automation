// Repositório das execuções e da trilha de auditoria (cada etapa registrada).
export function criarRepositorioExecucoes(db) {
  const sql = {
    iniciar: db.prepare(`INSERT INTO execucoes (automacao_id, automacao_versao, modo, horario_previsto)
                         VALUES (?, ?, ?, ?)`),
    terminar: db.prepare(`
      UPDATE execucoes
         SET status = @status, erro_tipo = @erro_tipo, erro_mensagem = @erro_mensagem,
             erro_etapa = @erro_etapa, tentativas = @tentativas,
             terminada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = @id`),
    etapa: db.prepare(`
      INSERT INTO execucao_etapas
        (execucao_id, tentativa, numero, acao, seletor, url, resultado, detalhe, screenshot, iniciada_em, terminada_em)
      VALUES (@execucao_id, @tentativa, @numero, @acao, @seletor, @url, @resultado, @detalhe, @screenshot, @iniciada_em, @terminada_em)`),
    // Reserva: INSERT OR IGNORE + chave única (automacao_id, horario_previsto).
    // Se o mesmo horário já foi reservado (mesmo após reiniciar o PC), nada é inserido.
    reservar: db.prepare(`INSERT OR IGNORE INTO execucoes (automacao_id, automacao_versao, modo, horario_previsto, status)
                         VALUES (?, ?, ?, ?, ?)`),
    marcarRodando: db.prepare(`UPDATE execucoes SET status = 'rodando', automacao_versao = ?,
                                  iniciada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`),
    porStatus: db.prepare('SELECT * FROM execucoes WHERE status = ? ORDER BY id'),
    ultimaDaAutomacao: db.prepare(`SELECT * FROM execucoes WHERE automacao_id = ? AND status NOT IN ('na_fila','rodando')
                                    ORDER BY id DESC LIMIT 1`),
    estatisticas: db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'sucesso') AS sucessos FROM execucoes
                               WHERE automacao_id = ? AND modo != 'teste' AND status IN ('sucesso','falha')`),
    porId: db.prepare('SELECT * FROM execucoes WHERE id = ?'),
    daAutomacao: db.prepare(`SELECT e.*, a.nome AS automacao_nome FROM execucoes e JOIN automacoes a ON a.id = e.automacao_id
                              WHERE e.automacao_id = ? ORDER BY e.id DESC LIMIT ?`),
    etapas: db.prepare('SELECT * FROM execucao_etapas WHERE execucao_id = ? ORDER BY id'),
    recentesDaAutomacao: db.prepare(`SELECT status FROM execucoes WHERE automacao_id = ? AND modo != 'teste' AND status IN ('sucesso','falha') ORDER BY id DESC LIMIT ?`),
    ultimas: db.prepare(`
      SELECT e.*, a.nome AS automacao_nome FROM execucoes e
        JOIN automacoes a ON a.id = e.automacao_id
       ORDER BY e.id DESC LIMIT ?`),
  };

  return {
    iniciar({ automacaoId, versao, modo, horarioPrevisto = null }) {
      return Number(sql.iniciar.run(automacaoId, versao, modo, horarioPrevisto).lastInsertRowid);
    },
    terminar(id, { status, erro = null, tentativas = 1 }) {
      sql.terminar.run({
        id, status, tentativas,
        erro_tipo: erro?.tipo ?? null,
        erro_mensagem: erro?.message ?? null,
        erro_etapa: erro?.etapa ?? null,
      });
    },
    registrarEtapa(registro) {
      sql.etapa.run({ tentativa: 1, seletor: null, url: null, detalhe: null, screenshot: null, ...registro });
    },
    // Devolve o id reservado, ou null se esse horário já tinha sido reservado antes.
    reservar({ automacaoId, versao, modo, horarioPrevisto = null, status = 'na_fila' }) {
      const r = sql.reservar.run(automacaoId, versao, modo, horarioPrevisto, status);
      return r.changes ? Number(r.lastInsertRowid) : null;
    },
    marcarRodando: (id, versao) => sql.marcarRodando.run(versao, id),
    porStatus: (status) => sql.porStatus.all(status),
    ultimaDaAutomacao: (automacaoId) => sql.ultimaDaAutomacao.get(automacaoId),
    estatisticas(automacaoId) {
      const { total, sucessos } = sql.estatisticas.get(automacaoId);
      return { total, sucessos: sucessos ?? 0, taxa: total ? (sucessos ?? 0) / total : null };
    },
    buscar: (id) => sql.porId.get(id),
    etapas: (id) => sql.etapas.all(id),
    ultimas: (limite = 10) => sql.ultimas.all(limite),
    daAutomacao: (automacaoId, limite = 20) => sql.daAutomacao.all(automacaoId, limite),
    // Quantas execuções reais (não-teste) seguidas terminaram em falha, da mais recente para trás.
    falhasSeguidas(automacaoId, olhar = 50) {
      let n = 0;
      for (const { status } of sql.recentesDaAutomacao.all(automacaoId, olhar)) {
        if (status !== 'falha') break;
        n++;
      }
      return n;
    },
  };
}
