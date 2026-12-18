// Onde ficam os "dados vivos" do sistema (banco, perfil do navegador, screenshots, logs).
// Ficam FORA do OneDrive de propósito: o OneDrive sincronizando arquivos abertos
// (como o SQLite e o perfil do Chrome) pode corrompê-los.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

export function pastaDeDados() {
  // Permite trocar a pasta (útil nos testes): AUTOMACAO_DADOS=C:\outra\pasta
  if (process.env.AUTOMACAO_DADOS) return process.env.AUTOMACAO_DADOS;
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'AutomacaoTarefa');
}

export function caminhos() {
  const raiz = pastaDeDados();
  return {
    raiz,
    banco: path.join(raiz, 'banco.sqlite'),
    perfil: path.join(raiz, 'perfil'),
    screenshots: path.join(raiz, 'screenshots'),
    logs: path.join(raiz, 'logs'),
  };
}

// Cria as pastas se ainda não existirem e devolve os caminhos.
export function prepararPastas() {
  const c = caminhos();
  for (const pasta of [c.raiz, c.perfil, c.screenshots, c.logs]) {
    fs.mkdirSync(pasta, { recursive: true });
  }
  return c;
}
