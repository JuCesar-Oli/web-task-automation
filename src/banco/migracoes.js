// Migrações: cada item da lista muda o banco um passo adiante.
// O SQLite guarda em "PRAGMA user_version" quantas já foram aplicadas,
// então ao abrir o banco só rodam as que faltam. Nunca edite uma migração
// antiga: para mudar algo, ADICIONE uma nova no final da lista.
export const migracoes = [
  // 1 — automações e histórico de versões da configuração
  `
  CREATE TABLE automacoes (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    nome             TEXT NOT NULL UNIQUE COLLATE NOCASE,
    status           TEXT NOT NULL DEFAULT 'desativada'
                     CHECK (status IN ('ativa','pausada','desativada','aguardando_login')),
    config_json      TEXT NOT NULL,
    versao           INTEGER NOT NULL DEFAULT 1,
    proxima_execucao TEXT,
    criada_em        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    atualizada_em    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE automacao_versoes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    automacao_id  INTEGER NOT NULL REFERENCES automacoes(id) ON DELETE CASCADE,
    versao        INTEGER NOT NULL,
    config_json   TEXT NOT NULL,
    origem        TEXT NOT NULL,             -- 'yaml', 'painel', 'telegram'...
    criada_em     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (automacao_id, versao)
  );
  `,

  // 2 — execuções e a trilha de auditoria de cada etapa
  `
  CREATE TABLE execucoes (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    automacao_id     INTEGER NOT NULL REFERENCES automacoes(id) ON DELETE CASCADE,
    automacao_versao INTEGER NOT NULL,          -- qual versão da config foi usada
    modo             TEXT NOT NULL CHECK (modo IN ('agendada','manual','teste')),
    horario_previsto TEXT,                      -- só para 'agendada' (usado contra duplicidade na fase 5)
    status           TEXT NOT NULL DEFAULT 'rodando'
                     CHECK (status IN ('na_fila','rodando','sucesso','falha','interrompida','perdida')),
    erro_tipo        TEXT,
    erro_mensagem    TEXT,
    erro_etapa       INTEGER,                   -- número da etapa (contando de 1)
    tentativas       INTEGER NOT NULL DEFAULT 1,
    iniciada_em      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    terminada_em     TEXT,
    UNIQUE (automacao_id, horario_previsto)
  );
  CREATE INDEX idx_execucoes_automacao ON execucoes (automacao_id, iniciada_em DESC);

  CREATE TABLE execucao_etapas (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    execucao_id   INTEGER NOT NULL REFERENCES execucoes(id) ON DELETE CASCADE,
    numero        INTEGER NOT NULL,             -- 1, 2, 3... (0 = verificação final)
    acao          TEXT NOT NULL,
    seletor       TEXT,
    url           TEXT,                         -- página em que a ação aconteceu
    resultado     TEXT NOT NULL CHECK (resultado IN ('ok','pulada','erro')),
    detalhe       TEXT,                         -- o que foi encontrado / por que falhou
    screenshot    TEXT,                         -- caminho do arquivo .png
    iniciada_em   TEXT NOT NULL,
    terminada_em  TEXT NOT NULL
  );
  CREATE INDEX idx_etapas_execucao ON execucao_etapas (execucao_id, numero);
  `,

  // 3 — em qual tentativa cada etapa aconteceu
  `
  ALTER TABLE execucao_etapas ADD COLUMN tentativa INTEGER NOT NULL DEFAULT 1;
  `,

  // 4 — caixa de saída das notificações (se o Telegram falhar, a mensagem espera aqui)
  `
  CREATE TABLE notificacoes_pendentes (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    destino           TEXT NOT NULL,              -- chat id do Telegram
    texto             TEXT NOT NULL,
    foto              TEXT,                       -- caminho de um screenshot (opcional)
    tentativas        INTEGER NOT NULL DEFAULT 0,
    proxima_tentativa TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    ultimo_erro       TEXT,
    criada_em         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
];

export function aplicarMigracoes(db) {
  const atual = db.pragma('user_version', { simple: true });
  for (let i = atual; i < migracoes.length; i++) {
    // Cada migração roda inteira ou não roda (transação).
    db.transaction(() => {
      db.exec(migracoes[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
  return migracoes.length;
}
