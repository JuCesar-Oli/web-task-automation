// Repositório: a única parte do código que escreve SQL das automações.
// Toda gravação valida antes e guarda uma cópia em automacao_versoes (dá para desfazer).
import { validarAutomacao } from '../automacoes/esquema.js';

export const STATUS = ['ativa', 'pausada', 'desativada', 'aguardando_login'];

export class ErroValidacao extends Error {
  constructor(erros, problemas = []) {
    super(`Configuração inválida:\n- ${erros.join('\n- ')}`);
    this.erros = erros;
    this.problemas = problemas;
  }
}

function deLinha(linha) {
  if (!linha) return null;
  const { config_json, ...resto } = linha;
  return { ...resto, config: JSON.parse(config_json) };
}

export function criarRepositorioAutomacoes(db) {
  const sql = {
    porId: db.prepare('SELECT * FROM automacoes WHERE id = ?'),
    porNome: db.prepare('SELECT * FROM automacoes WHERE nome = ?'),
    listar: db.prepare('SELECT * FROM automacoes ORDER BY nome'),
    inserir: db.prepare('INSERT INTO automacoes (nome, config_json) VALUES (?, ?)'),
    atualizar: db.prepare(`
      UPDATE automacoes
         SET nome = ?, config_json = ?, versao = versao + 1, proxima_execucao = NULL,
             atualizada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ?`),
    versao: db.prepare('INSERT INTO automacao_versoes (automacao_id, versao, config_json, origem) VALUES (?, ?, ?, ?)'),
    versoes: db.prepare('SELECT versao, origem, criada_em, config_json FROM automacao_versoes WHERE automacao_id = ? ORDER BY versao DESC'),
    // Mudar status ou config zera proxima_execucao: o agendador recalcula a partir de AGORA
    // (assim reativar não dispara horários antigos).
    status: db.prepare(`UPDATE automacoes SET status = ?, proxima_execucao = NULL, atualizada_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`),
    remover: db.prepare('DELETE FROM automacoes WHERE id = ?'),
    proxima: db.prepare('UPDATE automacoes SET proxima_execucao = ? WHERE id = ?'),
  };

  function validar(config) {
    const r = validarAutomacao(config);
    if (!r.ok) throw new ErroValidacao(r.erros, r.problemas);
    return r.dados;
  }

  const repo = {
    buscarPorId: (id) => deLinha(sql.porId.get(id)),
    buscarPorNome: (nome) => deLinha(sql.porNome.get(nome)),
    listar: () => sql.listar.all().map(deLinha),

    // Nova automação começa DESATIVADA: você testa antes de ligar o agendamento.
    criar: db.transaction((config, origem = 'desconhecida') => {
      const dados = validar(config);
      const json = JSON.stringify(dados);
      const { lastInsertRowid: id } = sql.inserir.run(dados.nome, json);
      sql.versao.run(id, 1, json, origem);
      return repo.buscarPorId(id);
    }),

    atualizar: db.transaction((id, config, origem = 'desconhecida') => {
      const atual = sql.porId.get(id);
      if (!atual) throw new Error(`Automação ${id} não existe`);
      const dados = validar(config);
      const json = JSON.stringify(dados);
      sql.atualizar.run(dados.nome, json, id);
      sql.versao.run(id, atual.versao + 1, json, origem);
      return repo.buscarPorId(id);
    }),

    // Usado na importação: se já existe uma com o mesmo nome, atualiza; senão cria.
    salvarPorNome(config, origem) {
      const dados = validar(config);
      const existente = sql.porNome.get(dados.nome);
      return existente
        ? { acao: 'atualizada', automacao: repo.atualizar(existente.id, dados, origem) }
        : { acao: 'criada', automacao: repo.criar(dados, origem) };
    },

    mudarStatus(id, status) {
      if (!STATUS.includes(status)) throw new Error(`Status inválido: ${status}`);
      const r = sql.status.run(status, id);
      if (r.changes === 0) throw new Error(`Automação ${id} não existe`);
      return repo.buscarPorId(id);
    },

    versoes: (id) => sql.versoes.all(id).map(deLinha),

    // Volta para uma versão antiga (gera uma versão NOVA com o conteúdo antigo).
    restaurarVersao(id, versao) {
      const v = repo.versoes(id).find((x) => x.versao === versao);
      if (!v) throw new Error(`Versão ${versao} não encontrada`);
      return repo.atualizar(id, v.config, `restaurada da v${versao}`);
    },

    remover: (id) => sql.remover.run(id).changes > 0,

    // Guarda o próximo horário calculado pelo agendador (Date ou null).
    definirProxima: (id, data) => sql.proxima.run(data ? data.toISOString() : null, id),
  };
  return repo;
}
