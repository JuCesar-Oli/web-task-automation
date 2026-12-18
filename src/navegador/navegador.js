// Abre o navegador REAL (Chromium do Playwright) usando um perfil persistente:
// cookies, localStorage e login ficam salvos na pasta do perfil entre execuções.
import { chromium } from 'playwright';
import fs from 'node:fs';
import { pegarTravaPerfil } from './trava.js';

export async function abrirNavegador({ perfil, visivel = true, esperarTravaMs }) {
  fs.mkdirSync(perfil, { recursive: true });
  const liberar = await pegarTravaPerfil(perfil, { esperarMs: esperarTravaMs });
  let contexto;
  try {
    contexto = await chromium.launchPersistentContext(perfil, {
      headless: !visivel,
      viewport: { width: 1280, height: 800 },
      locale: 'pt-BR',
    });
  } catch (e) {
    liberar();
    throw e;
  }
  // Se o navegador fechar por qualquer motivo (você fechou a janela, travou), libera a trava.
  contexto.once('close', liberar);
  // O perfil persistente já abre com uma aba; reaproveitamos ela.
  const pagina = contexto.pages()[0] ?? await contexto.newPage();
  return {
    contexto,
    pagina,
    async fechar() {
      try { await contexto.close(); } catch { /* já estava fechado */ }
      liberar();
    },
  };
}
