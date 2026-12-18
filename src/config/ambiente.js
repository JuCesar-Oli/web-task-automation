// Lê o arquivo .env (segredos e configurações locais) e devolve tudo organizado.
// Usa o leitor de .env que já vem no Node (process.loadEnvFile), sem biblioteca extra.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raizProjeto = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function carregarAmbiente(arquivo = path.join(raizProjeto, '.env')) {
  if (fs.existsSync(arquivo)) process.loadEnvFile(arquivo);
  const lerIds = (variavel) => {
    const ids = (process.env[variavel] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const id of ids) {
      if (!/^-?\d+$/.test(id)) throw new Error(`${variavel} tem um ID inválido: "${id}" (precisa ser número)`);
    }
    return ids;
  };
  return {
    telegramToken: process.env.TELEGRAM_TOKEN?.trim() || null,
    telegramAdmins: lerIds('TELEGRAM_ADMINS'),       // podem tudo
    telegramLeitores: lerIds('TELEGRAM_LEITORES'),   // só consultam (/status, /listar, /historico)
    // 'tudo' | 'importante' (só falhas, sessão, conexão, perdidas)
    notificacoesNivel: process.env.NOTIFICACOES_NIVEL === 'importante' ? 'importante' : 'tudo',
    // Painel web: só no próprio PC por padrão. Para acessar de longe pelo Tailscale,
    // coloque em PAINEL_HOST o IP do Tailscale (100.x.y.z).
    painelHost: process.env.PAINEL_HOST?.trim() || '127.0.0.1',
    painelPorta: Number(process.env.PAINEL_PORTA) || 3210,
    painelSenhaHash: process.env.PAINEL_SENHA_HASH?.trim() || null,
    // Limpeza automática: quantos dias guardar logs e screenshots.
    logsDias: Number(process.env.LOGS_DIAS) || 30,
    screenshotsDias: Number(process.env.SCREENSHOTS_DIAS) || 30,
  };
}
