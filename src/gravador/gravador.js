// Gravador de passos: abre o navegador REAL (com sua sessão), você usa o site
// normalmente e cada ação vira uma etapa, com a imagem do elemento.
// Só serve para MONTAR a automação; quem executa depois é o motor.
import { localizar } from '../motor/localizar.js';
import path from 'node:path';
import fs from 'node:fs';
import { abrirNavegador } from '../navegador/navegador.js';
import { OVERLAY } from './overlay.js';

const MODOS = ['gravando', 'marcar', 'pausado'];

// Transforma o que o usuário fez em uma etapa (ou condição) da automação.
export function eventoParaEtapa(ev) {
  const melhor = ev.candidatos?.find((c) => c.qtd === 1) ?? ev.candidatos?.[0];
  const seletor = melhor?.seletor;
  const aviso = !melhor ? 'Não consegui descrever esse elemento.'
    : melhor.qtd === 1 ? null
      : `O melhor seletor encontrou ${melhor.qtd} elementos. Escolha outro ou ajuste à mão.`;
  const base = { aviso, candidatos: ev.candidatos ?? [], url: ev.url, descricao: ev.texto };

  switch (ev.tipo) {
    case 'clique':
      return { ...base, tipo: 'etapa', etapa: { acao: 'clicar', seletor } };
    case 'duplo': // o painel troca os 2 cliques simples que vieram antes por este passo
      return { ...base, tipo: 'etapa', etapa: { acao: 'clicar_duas_vezes', seletor } };
    case 'preencher':
      return { ...base, tipo: 'etapa', etapa: { acao: 'preencher', seletor, valor: ev.valor ?? '' } };
    case 'selecionar':
      return { ...base, tipo: 'etapa', etapa: { acao: 'selecionar', seletor, valor: ev.valor ?? '' } };
    case 'marcar':
      if (ev.marcarComo === 'aguardar') return { ...base, tipo: 'etapa', etapa: { acao: 'aguardar_elemento', seletor } };
      if (ev.marcarComo === 'sumir') return { ...base, tipo: 'etapa', etapa: { acao: 'aguardar_sumir', seletor } };
      if (ev.marcarComo === 'texto') {
        return ev.texto
          ? { ...base, tipo: 'etapa', etapa: { acao: 'verificar_texto', texto: ev.texto } }
          : { ...base, tipo: 'etapa', etapa: { acao: 'aguardar_elemento', seletor }, aviso: 'Elemento sem texto: virou "esperar aparecer".' };
      }
      if (ev.marcarComo === 'sucesso') {
        return { ...base, tipo: 'sucesso', condicao: ev.texto && ev.texto.length <= 60 ? { texto: ev.texto } : { elemento: seletor } };
      }
      if (ev.marcarComo === 'logado') return { ...base, tipo: 'login', condicao: { elemento: seletor } };
      return null;
    case 'aviso':
      return { tipo: 'aviso', texto: ev.texto };
    default:
      return null;
  }
}

export function criarGravador({ pastas, abrir = abrirNavegador, visivel = true, log = () => {} }) {
  let sessao = null;
  const ouvintes = new Set();
  const emitir = (ev) => { for (const f of ouvintes) { try { f(ev); } catch { /* ouvinte com erro não derruba */ } } };

  async function miniatura(pagina, rect) {
    if (!rect || rect.width < 1 || rect.height < 1) return null;
    const vp = pagina.viewportSize() ?? { width: 1280, height: 800 };
    const m = 12;
    const x = Math.max(0, rect.x - m);
    const y = Math.max(0, rect.y - m);
    const clip = { x, y, width: Math.min(vp.width - x, rect.width + 2 * m), height: Math.min(vp.height - y, rect.height + 2 * m) };
    if (clip.width < 1 || clip.height < 1) return null;
    const arquivo = path.join(sessao.pasta, `${++sessao.contador}.png`);
    try {
      await pagina.screenshot({ path: arquivo, clip, timeout: 3000 });
      return arquivo;
    } catch {
      return null; // a página já mudou: segue sem imagem
    }
  }

  const g = {
    ativo: () => Boolean(sessao),
    modo: () => sessao?.modo ?? null,
    pagina: () => sessao?.nav.contexto.pages().at(-1) ?? null,

    ouvir(fn) { ouvintes.add(fn); return () => ouvintes.delete(fn); },

    async iniciar({ url }) {
      if (sessao) throw new Error('Já existe uma gravação aberta');
      if (!/^https?:\/\//i.test(url ?? '')) throw new Error('Informe a URL inicial (http:// ou https://)');
      const pasta = path.join(pastas.screenshots, 'gravacoes', String(Date.now()));
      fs.mkdirSync(pasta, { recursive: true });
      // esperarTravaMs curto: se uma execução estiver usando o navegador, avisa logo.
      const nav = await abrir({ perfil: pastas.perfil, visivel, esperarTravaMs: 3000 });
      sessao = { nav, modo: 'gravando', pasta, contador: 0 };

      await nav.contexto.exposeBinding('__gravadorModo', () => sessao?.modo ?? 'pausado');
      await nav.contexto.exposeBinding('__gravadorDefinirModo', (_src, m) => g.definirModo(m, { daPagina: true }));
      await nav.contexto.exposeBinding('__gravadorEnviar', async ({ page }, ev) => {
        if (!sessao) return;
        const resultado = eventoParaEtapa(ev);
        if (!resultado) return;
        if (ev.rect && resultado.tipo !== 'aviso') resultado.miniatura = await miniatura(page, ev.rect);
        emitir(resultado);
      });
      await nav.contexto.addInitScript({ content: OVERLAY });
      nav.contexto.once('close', () => {
        if (!sessao) return;
        sessao = null;
        emitir({ tipo: 'encerrada', motivo: 'O navegador foi fechado' });
      });

      emitir({ tipo: 'iniciada', url });
      emitir({ tipo: 'etapa', etapa: { acao: 'abrir_url' }, url, descricao: 'Abrir a página inicial', candidatos: [] });
      await nav.pagina.goto(url, { waitUntil: 'load' }).catch((e) => emitir({ tipo: 'aviso', texto: `Não consegui abrir ${url}: ${e.message.split('\n')[0]}` }));
      log(`Gravação iniciada em ${url}`);
      return { ok: true };
    },

    async definirModo(m, { daPagina = false } = {}) {
      if (!sessao || !MODOS.includes(m)) return false;
      sessao.modo = m;
      emitir({ tipo: 'modo', modo: m });
      // Atualiza a barrinha na página (quando a mudança veio do painel).
      if (!daPagina) {
        for (const p of sessao.nav.contexto.pages()) await p.evaluate(() => window.__gravadorAtualizar?.()).catch(() => {});
      }
      return true;
    },

    // Testa um seletor na página que está aberta na gravação e destaca o elemento.
    async testarSeletor(seletor) {
      const pagina = g.pagina();
      if (!pagina) return null;
      const loc = localizar(pagina, seletor);
      const qtd = await loc.count();
      const visivel = qtd ? await loc.first().isVisible() : false;
      if (qtd) await loc.first().highlight().catch(() => {});
      return { qtd, visivel, url: pagina.url() };
    },

    async parar() {
      if (!sessao) return false;
      const { nav } = sessao;
      sessao = null;
      await nav.fechar();
      emitir({ tipo: 'encerrada', motivo: 'Gravação finalizada' });
      return true;
    },
  };
  return g;
}
