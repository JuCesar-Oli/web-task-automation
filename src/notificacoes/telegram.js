// Envio pelo Telegram usando a biblioteca grammY (só a parte de API, sem o bot de comandos).
import fs from 'node:fs';
import { Api, InputFile, GrammyError } from 'grammy';

export function criarEnviadorTelegram(token) {
  const api = new Api(token);
  return async function enviar({ destino, texto, foto }) {
    try {
      if (foto && fs.existsSync(foto)) {
        // Legenda de foto tem limite de 1024 caracteres no Telegram.
        await api.sendPhoto(destino, new InputFile(foto), { caption: texto.slice(0, 1024), parse_mode: 'HTML' });
      } else {
        await api.sendMessage(destino, texto, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
      }
    } catch (e) {
      // 400/403 = problema na mensagem ou chat (ex.: você bloqueou o bot): repetir não resolve.
      if (e instanceof GrammyError && (e.error_code === 400 || e.error_code === 403)) e.permanente = true;
      throw e;
    }
  };
}

// Mostra quem mandou mensagem para o bot recentemente (para descobrir seu ID).
export async function listarQuemFalouComBot(token) {
  const api = new Api(token);
  const eu = await api.getMe();
  const updates = await api.getUpdates({ limit: 50, timeout: 0 });
  const vistos = new Map();
  for (const u of updates) {
    const m = u.message ?? u.edited_message;
    if (m?.from) vistos.set(m.from.id, `${m.from.first_name ?? ''} ${m.from.last_name ?? ''}`.trim() + (m.from.username ? ` (@${m.from.username})` : ''));
  }
  return { bot: eu.username, usuarios: [...vistos].map(([id, nome]) => ({ id, nome })) };
}
