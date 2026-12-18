import { localizar } from './localizar.js';
// Condições verificáveis na página (sem IA): elemento visível, elemento ausente,
// texto visível, trecho na URL. Usadas em confirmar_com, ja_concluido_se,
// sucesso_se e nas regras de login.

export function descreverCondicao(c) {
  if (c.elemento) return `elemento "${c.elemento}" visível`;
  if (c.sem_elemento) return `elemento "${c.sem_elemento}" ausente`;
  if (c.texto) return `texto "${c.texto}" na página`;
  if (c.url_contem) return `URL contendo "${c.url_contem}"`;
  return '(condição vazia)';
}

// Olha a página AGORA, sem esperar. Devolve true/false.
export async function avaliarCondicao(pagina, c) {
  if (c.elemento) return localizar(pagina, c.elemento).first().isVisible();
  if (c.sem_elemento) return !(await localizar(pagina, c.sem_elemento).filter({ visible: true }).count());
  if (c.texto) return pagina.getByText(c.texto).first().isVisible();
  if (c.url_contem) return pagina.url().includes(c.url_contem);
  return false;
}

// Espera a condição ficar verdadeira até o timeout. Devolve true/false (não lança erro).
// Usa as esperas do próprio Playwright, que reagem às mudanças da página
// (nada de "esperar 5 segundos e torcer").
export async function esperarCondicao(pagina, c, timeout) {
  try {
    if (c.elemento) {
      await localizar(pagina, c.elemento).first().waitFor({ state: 'visible', timeout });
    } else if (c.sem_elemento) {
      await localizar(pagina, c.sem_elemento).filter({ visible: true }).first().waitFor({ state: 'detached', timeout });
    } else if (c.texto) {
      await pagina.getByText(c.texto).first().waitFor({ state: 'visible', timeout });
    } else if (c.url_contem) {
      await pagina.waitForURL((u) => u.href.includes(c.url_contem), { timeout, waitUntil: 'commit' });
    }
    return true;
  } catch (e) {
    if (e?.name === 'TimeoutError') return false;
    throw e;
  }
}
