// Script que roda DENTRO da página do site, só durante a GRAVAÇÃO (montagem dos passos).
// Ele não é usado quando a automação executa: lá, o motor só clica e lê a tela.
//
// O que ele faz:
//  - mostra uma barrinha flutuante (Gravar / Marcar elemento / Pausar);
//  - contorna o elemento embaixo do mouse;
//  - quando você clica/preenche/seleciona, descreve o elemento (seletores possíveis
//    e quantos elementos cada um encontra) e manda para o gravador no Node.
// Comunicação: funções "__gravador*" que o Node expõe com exposeBinding.
export const OVERLAY = String.raw`
(() => {
  if (window.top !== window || window.__gravadorInstalado) return;
  window.__gravadorInstalado = true;

  const INTERATIVOS = 'button, a, input, select, textarea, label, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=option], [onclick]';
  const ATRIBUTOS = ['data-testid', 'data-test', 'data-qa', 'data-cy', 'name', 'aria-label', 'placeholder', 'title', 'alt'];
  let modo = 'pausado';
  let host, raiz, caixa, barra, menu, captura;

  // ---------- Seletores candidatos ----------
  const aspas = (v) => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const contarCss = (sel) => { try { return document.querySelectorAll(sel).length; } catch { return 0; } };
  const textoDe = (el) => (el.innerText || el.value || '').trim().replace(/\s+/g, ' ');
  const idEstavel = (id) => id && !/\d{4,}|^[0-9]|[:]|^(ember|react|radix|mui)/i.test(id);

  function caminhoCss(el) {
    const partes = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
      if (idEstavel(e.id)) { partes.unshift('#' + CSS.escape(e.id)); break; }
      let p = e.tagName.toLowerCase();
      const irmaos = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : [];
      if (irmaos.length > 1) p += ':nth-of-type(' + (irmaos.indexOf(e) + 1) + ')';
      partes.unshift(p);
      if (partes.length >= 6) break;
    }
    return partes.join(' > ');
  }

  function candidatos(el) {
    const tag = el.tagName.toLowerCase();
    const lista = [];
    const add = (seletor, qtd, tipo) => { if (seletor && !lista.some((c) => c.seletor === seletor)) lista.push({ seletor, qtd, tipo }); };
    if (idEstavel(el.id)) add('#' + CSS.escape(el.id), contarCss('#' + CSS.escape(el.id)), 'id');
    for (const a of ATRIBUTOS) {
      const v = el.getAttribute(a);
      if (v && v.length <= 80) { const s = tag + '[' + a + '=' + aspas(v) + ']'; add(s, contarCss(s), 'atributo'); }
    }
    const t = textoDe(el);
    if (t && t.length <= 50 && !['input', 'select', 'textarea'].includes(tag)) {
      const qtd = [...document.querySelectorAll(tag)].filter((e) => textoDe(e) === t).length;
      add(tag + ':text-is(' + aspas(t) + ')', qtd, 'texto');
    }
    const caminho = caminhoCss(el);
    add(caminho, contarCss(caminho), 'posição');
    // Únicos primeiro, mantendo a ordem de preferência (id > atributo > texto > posição).
    return lista.sort((a, b) => (a.qtd === 1 ? 0 : 1) - (b.qtd === 1 ? 0 : 1));
  }

  function descrever(el) {
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      texto: textoDe(el).slice(0, 80),
      candidatos: candidatos(el),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  }

  const alvoDe = (e) => {
    const caminho = e.composedPath ? e.composedPath() : [e.target];
    if (caminho.includes(host)) return null; // clique na própria barrinha/menu do gravador
    const el = caminho[0];
    if (!(el instanceof Element)) return null;
    return el.closest(INTERATIVOS) || el;
  };
  // Elemento da PÁGINA (ignorando o gravador) num ponto da tela.
  function elementoEm(x, y) {
    const el = document.elementsFromPoint(x, y).find((e) => e !== host && !host.contains(e));
    return el ? (el.closest(INTERATIVOS) || el) : null;
  }
  function contornar(el) {
    if (!el) { caixa.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(caixa.style, { display: 'block', left: r.x - 2 + 'px', top: r.y - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
  }
  const ehCampoTexto = (el) => (el.tagName === 'INPUT' && !['button', 'submit', 'checkbox', 'radio', 'reset', 'image', 'file'].includes(el.type))
    || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
  const enviar = (ev) => window.__gravadorEnviar && window.__gravadorEnviar(ev);

  // ---------- Interface (Shadow DOM: o CSS do site não interfere) ----------
  function montar() {
    host = document.createElement('div');
    host.setAttribute('data-gravador', '');
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:0;pointer-events:none';
    raiz = host.attachShadow({ mode: 'open' });
    raiz.innerHTML = '<style>'
      + ':host{all:initial}*{box-sizing:border-box;font:13px/1.3 system-ui,Segoe UI,sans-serif}'
      + '.caixa{position:fixed;border:2px solid #e5484d;background:rgba(229,72,77,.08);border-radius:4px;pointer-events:none;display:none;transition:all .05s}'
      + '.caixa.marcar{border-color:#3e63dd;background:rgba(62,99,221,.1)}'
      + '.barra{position:fixed;right:16px;bottom:16px;display:flex;gap:6px;align-items:center;padding:8px;background:#1c1c1f;color:#fff;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.3);pointer-events:auto}'
      + '.barra b{padding:0 6px;font-weight:600}'
      + 'button{border:0;border-radius:8px;padding:7px 10px;background:#2e2e33;color:#fff;cursor:pointer}'
      + 'button:hover{background:#3a3a40}button.ativo{background:#e5484d}button.ativo.marcar{background:#3e63dd}'
      + '.menu{position:fixed;display:none;flex-direction:column;gap:4px;padding:8px;background:#1c1c1f;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.3);pointer-events:auto;min-width:220px}'
      + '.menu p{margin:0 0 4px;color:#aaa;font-size:12px}.menu button{text-align:left}'
      + '.captura{position:fixed;inset:0;cursor:crosshair;display:none;pointer-events:auto}'
      + '</style>'
      + '<div class="captura"></div><div class="caixa"></div>'
      + '<div class="barra"><b>● Gravador</b>'
      + '<button data-modo="gravando" title="Seus cliques e o que você digitar viram etapas">Gravar</button>'
      + '<button data-modo="marcar" title="Clique num elemento para esperar por ele ou conferir o texto (o clique não acontece)">🎯 Marcar elemento</button>'
      + '<button data-modo="pausado" title="Navegue livremente sem gravar">⏸ Pausar</button></div>'
      + '<div class="menu"><p>O que fazer com este elemento?</p>'
      + '<button data-marcar="aguardar">⏳ Esperar ele aparecer</button>'
      + '<button data-marcar="texto">🔎 Conferir que este texto aparece</button>'
      + '<button data-marcar="sumir">👻 Esperar ele sumir</button>'
      + '<button data-marcar="sucesso">🏁 Isto prova que deu certo (sucesso)</button>'
      + '<button data-marcar="logado">🔑 Isto só aparece quando estou logado</button>'
      + '<button data-marcar="cancelar">✖ Cancelar</button></div>';
    caixa = raiz.querySelector('.caixa');
    barra = raiz.querySelector('.barra');
    menu = raiz.querySelector('.menu');
    captura = raiz.querySelector('.captura');
    // Modo marcar: uma camada transparente cobre a página. Ela recebe o clique
    // (assim nada acontece no site) e descobre o elemento embaixo pela posição.
    // Funciona até com botões desabilitados, que não disparam eventos de clique.
    captura.addEventListener('mousemove', (e) => contornar(elementoEm(e.clientX, e.clientY)));
    captura.addEventListener('click', (e) => {
      const el = elementoEm(e.clientX, e.clientY);
      if (!el) return;
      menu.__alvo = el;
      const r = el.getBoundingClientRect();
      Object.assign(menu.style, { display: 'flex', left: Math.min(r.x, innerWidth - 240) + 'px', top: Math.min(r.bottom + 6, innerHeight - 220) + 'px' });
    });
    barra.addEventListener('click', (e) => {
      const m = e.target.closest('button')?.dataset.modo;
      if (m) { window.__gravadorDefinirModo && window.__gravadorDefinirModo(m); aplicarModo(m); }
    });
    menu.addEventListener('click', (e) => {
      const escolha = e.target.closest('button')?.dataset.marcar;
      if (!escolha) return;
      menu.style.display = 'none';
      if (escolha !== 'cancelar' && menu.__alvo) enviar({ tipo: 'marcar', marcarComo: escolha, ...descrever(menu.__alvo), url: location.href });
      menu.__alvo = null;
    });
    document.documentElement.appendChild(host);
  }

  function aplicarModo(m) {
    modo = m;
    if (!barra) return;
    barra.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('ativo', b.dataset.modo === m);
      b.classList.toggle('marcar', b.dataset.modo === 'marcar');
    });
    caixa.className = 'caixa' + (m === 'marcar' ? ' marcar' : '');
    captura.style.display = m === 'marcar' ? 'block' : 'none';
    if (m !== 'marcar') menu.style.display = 'none';
    if (m === 'pausado') caixa.style.display = 'none';
  }
  window.__gravadorAtualizar = async () => aplicarModo(await window.__gravadorModo());

  // ---------- Eventos da página ----------
  document.addEventListener('mousemove', (e) => {
    if (modo !== 'gravando' || !caixa) return;
    contornar(alvoDe(e));
  }, true);

  // Clique duplo: vira um passo "Clicar duas vezes".
  document.addEventListener('dblclick', (e) => {
    const el = alvoDe(e);
    if (el && modo === 'gravando' && !ehCampoTexto(el)) enviar({ tipo: 'duplo', ...descrever(el), url: location.href });
  }, true);

  // Gravar: avisa no mousedown (antes do clique trocar de página).
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const el = alvoDe(e);
    if (!el) return;
    if (modo === 'gravando' && !ehCampoTexto(el)) enviar({ tipo: 'clique', ...descrever(el), url: location.href });
  }, true);


  // Preencher / selecionar: grava quando o valor muda.
  document.addEventListener('change', (e) => {
    if (modo !== 'gravando') return;
    const el = alvoDe(e);
    if (!el) return;
    if (el.type === 'password') {
      enviar({ tipo: 'aviso', texto: 'Campo de senha ignorado: o sistema nunca grava senhas. Faça o login manual (/login) e use a sessão salva.' });
      return;
    }
    if (el.tagName === 'SELECT') {
      enviar({ tipo: 'selecionar', valor: el.selectedOptions[0]?.text?.trim() ?? el.value, ...descrever(el), url: location.href });
    } else if (ehCampoTexto(el)) {
      enviar({ tipo: 'preencher', valor: el.value ?? el.innerText, ...descrever(el), url: location.href });
    }
  }, true);

  const iniciar = () => { montar(); window.__gravadorAtualizar(); };
  if (document.documentElement) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);
})();
`;
