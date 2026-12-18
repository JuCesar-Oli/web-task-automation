import Database from 'better-sqlite3';
import { aplicarMigracoes } from './migracoes.js';

// Abre (ou cria) o banco e deixa ele pronto para uso.
// caminho ':memory:' cria um banco temporário na memória (usado nos testes).
export function abrirBanco(caminho) {
  const db = new Database(caminho);
  db.pragma('journal_mode = WAL');   // leituras não travam escritas; mais resistente a quedas
  db.pragma('foreign_keys = ON');    // respeita as ligações entre tabelas
  db.pragma('busy_timeout = 5000');  // se o banco estiver ocupado, espera até 5s em vez de falhar
  aplicarMigracoes(db);
  return db;
}
