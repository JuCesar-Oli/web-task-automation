// Painel de automações — JavaScript puro, sem framework.
// Organização: utilidades → API → telas (painel, histórico, execução, editor) → rotas.

// ================= Utilidades =================
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const conteudo = $('#conteudo');

// Cria elementos: h('button', { class: 'botao', onClick: fn }, 'Texto').
// Textos sempre entram como texto (nunca como HTML): seguro contra injeção.
function h(tag, props = {}, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (['value', 'checked', 'disabled', 'hidden', 'textContent', 'open', 'selected'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat(Infinity)) {
    if (f === null || f === undefined || f === false) continue;
    el.append(f instanceof Node ? f : String(f));
  }
  return el;
}

function avisar(texto, tipo = '') {
  const el = h('div', { class: `aviso ${tipo}`, role: 'status' }, texto);
  $('#avisos').append(el);
  setTimeout(() => el.remove(), tipo === 'erro' ? 7000 : 4000);
}

const dialogo = $('#dialogo');
function confirmar(texto, { ok = 'Confirmar', perigo = false } = {}) {
  return new Promise((resolver) => {
    dialogo.className = '';
    dialogo.replaceChildren(h('form', { method: 'dialog', class: 'caixa' },
      h('p', {}, texto),
      h('div', { class: 'botoes' },
        h('button', { class: 'botao', value: 'nao' }, 'Cancelar'),
        h('button', { class: `botao ${perigo ? 'perigo' : 'primario'}`, value: 'sim', autofocus: true }, ok))));
    dialogo.onclose = () => resolver(dialogo.returnValue === 'sim');
    dialogo.showModal();
  });
}
function verImagem(src) {
  dialogo.className = 'imagem';
  dialogo.replaceChildren(h('img', { src, alt: 'Screenshot', onClick: () => dialogo.close() }));
  dialogo.onclose = null;
  dialogo.showModal();
}
const urlArquivo = (caminho) => `/api/arquivo?caminho=${encodeURIComponent(caminho)}`;

function fmtData(iso, fuso = 'America/Sao_Paulo') {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
function fmtDuracao(inicio, fim) {
  if (!inicio || !fim) return '—';
  const s = Math.round((new Date(fim) - new Date(inicio)) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}min ${s % 60}s`;
}

const STATUS_AUTOMACAO = { ativa: 'Ativa', pausada: 'Pausada', desativada: 'Desativada', aguardando_login: 'Aguardando login' };
const STATUS_EXEC = { sucesso: '✅ Sucesso', falha: '❌ Falha', interrompida: '⏹ Interrompida', perdida: '⚠️ Perdida', rodando: '▶️ Rodando', na_fila: '⏳ Na fila' };
const MOTIVOS = {
  ELEMENTO_NAO_ENCONTRADO: 'Elemento não encontrado', ELEMENTO_AMBIGUO: 'Seletor ambíguo', ELEMENTO_INVISIVEL: 'Elemento invisível',
  ELEMENTO_DESABILITADO: 'Botão não respondeu', VERIFICACAO_FALHOU: 'Resultado não apareceu', SESSAO_EXPIRADA: 'Sessão expirada',
  SEM_INTERNET: 'Sem internet', SITE_FORA: 'Site fora do ar', TIMEOUT: 'Demorou demais', TEMPO_ESGOTADO: 'Tempo máximo esgotado',
  NAVEGADOR_QUEBROU: 'Navegador travou', PERFIL_EM_USO: 'Navegador ocupado', INTERROMPIDA: 'Interrompida', PERDIDA: 'Horário perdido',
  ERRO_INESPERADO: 'Erro inesperado',
};
const pilula = (status, texto) => h('span', { class: `pilula ${status}` }, texto ?? STATUS_AUTOMACAO[status] ?? status);

// ================= API =================
async function api(metodo, rota, corpo) {
  const r = await fetch(rota, {
    method: metodo,
    headers: { 'content-type': 'application/json', 'x-painel': '1' },
    // POST sem dados manda "{}": o servidor recusa corpo vazio quando o tipo é JSON.
    body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}),
  });
  if (r.status === 401 && rota !== '/api/entrar') { telaLogin(); throw new Error('Entre com a senha'); }
  const dados = (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    const e = new Error(dados?.erro ?? dados?.erros?.join(' · ') ?? `Erro ${r.status}`);
    e.dados = dados;
    throw e;
  }
  return dados;
}
const tentar = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { if (e.message !== 'Entre com a senha') avisar(e.message, 'erro'); return undefined; }
};

// ================= Indicador do topo + eventos ao vivo =================
let ultimoStatus = null;
async function atualizarIndicador() {
  try {
    ultimoStatus = await api('GET', '/api/status');
  } catch { return; }
  const ind = $('#indicador-execucao');
  const atual = ultimoStatus.emExecucao;
  ind.hidden = !atual && !ultimoStatus.gravacao?.ativa;
  ind.textContent = atual ? `Rodando: ${atual.nome}` : 'Gravando passos';
}

let recarregarTela = null; // a tela atual pode pedir para ser atualizada quando algo mudar
let espera = null;
function ligarEventos() {
  const fonte = new EventSource('/api/eventos');
  fonte.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.tipo === 'execucao_terminada') {
      const nome = ultimoStatus?.automacoes.find((a) => a.id === ev.automacaoId)?.nome ?? 'Automação';
      avisar(`${nome}: ${STATUS_EXEC[ev.status] ?? ev.status}`, ev.status === 'sucesso' ? 'ok' : 'erro');
    }
    clearTimeout(espera);
    espera = setTimeout(() => { atualizarIndicador(); recarregarTela?.(); }, 300);
  };
}

// ================= Login =================
function telaLogin() {
  document.querySelector('.topo nav').hidden = true;
  const erro = h('p', { class: 'erro-campo' });
  const senha = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'Senha' });
  conteudo.replaceChildren(h('form', {
    class: 'cartao tela-login',
    onSubmit: async (e) => {
      e.preventDefault();
      try {
        await api('POST', '/api/entrar', { senha: senha.value });
        location.hash = '#/';
        iniciar();
      } catch (err) { erro.textContent = err.message; }
    },
  }, h('h1', {}, '⚙️ Automações'), h('p', { class: 'subtitulo' }, 'Digite a senha do painel.'), senha, erro,
  h('button', { class: 'botao primario' }, 'Entrar')));
  senha.focus();
}

// ================= Ações comuns =================
const acoes = {
  executar: tentar(async (a, modo = 'manual') => {
    const texto = modo === 'teste'
      ? `Rodar "${a.nome}" em modo teste? As ações acontecem de verdade no site; só não contam nas estatísticas.`
      : `Rodar "${a.nome}" agora?`;
    if (!(await confirmar(texto, { ok: modo === 'teste' ? 'Testar' : 'Executar' }))) return;
    const r = await api('POST', `/api/automacoes/${a.id}/executar`, { modo });
    if (!r.ok) return avisar(r.motivo, 'erro');
    avisar(r.posicao ? `Entrou na fila (posição ${r.posicao}).` : 'Execução iniciada. O navegador vai abrir no computador.', 'ok');
    atualizarIndicador();
  }),
  ativar: tentar(async (a) => {
    const r = await api('POST', `/api/automacoes/${a.id}/ativar`);
    avisar(`"${a.nome}" ativa. Próxima: ${fmtData(r.proxima, r.automacao.config.agenda.fuso)}`, 'ok');
  }),
  pausar: tentar(async (a) => {
    if (!(await confirmar(`Pausar "${a.nome}"? Os horários deixam de rodar até você ativar de novo.`, { ok: 'Pausar' }))) return;
    await api('POST', `/api/automacoes/${a.id}/pausar`);
    avisar(`"${a.nome}" pausada.`);
  }),
  parar: tentar(async () => {
    if (!(await confirmar('Interromper a execução agora? O navegador será fechado.', { ok: 'Interromper', perigo: true }))) return;
    await api('POST', '/api/parar');
  }),
};

// ================= Tela: Painel =================
async function telaPainel() {
  const [s, execs] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/execucoes?limite=8')]);
  ultimoStatus = s;
  const ativas = s.automacoes.filter((a) => a.status === 'ativa').length;

  const arquivo = h('input', {
    type: 'file', accept: '.yaml,.yml', hidden: true,
    onChange: tentar(async (e) => {
      const texto = await e.target.files[0].text();
      const r = await api('POST', '/api/importar', { yaml: texto });
      avisar(`"${r.automacao.nome}" ${r.acao}.`, 'ok');
      location.hash = `#/automacao/${r.automacao.id}`;
    }),
  });

  const recarregar = async () => { if (location.hash === '' || location.hash === '#/') conteudo.replaceChildren(...(await montar())); };
  recarregarTela = recarregar;

  async function montar() {
    const st = await api('GET', '/api/status');
    const ex = await api('GET', '/api/execucoes?limite=8');
    return corpo(st, ex);
  }

  function corpo(st, ex) {
    const partes = [
      h('div', { class: 'cabecalho' },
        h('div', {}, h('h1', {}, 'Painel'), h('p', { class: 'subtitulo' }, `${st.automacoes.length} automação(ões) · ${ativas} ativa(s)`)),
        h('div', { class: 'acoes' },
          arquivo,
          h('button', { class: 'botao', onClick: () => arquivo.click() }, '📥 Importar YAML'),
          h('a', { class: 'botao primario', href: '#/nova' }, '+ Nova automação'))),
    ];
    if (st.emExecucao) {
      partes.push(h('div', { class: 'cartao rodando-agora' },
        h('span', { class: 'indicador' }, 'Rodando agora'),
        h('b', {}, st.emExecucao.nome), h('span', { class: 'subtitulo' }, `(${st.emExecucao.modo})`),
        st.naFila.length ? h('span', { class: 'subtitulo' }, ` · na fila: ${st.naFila.map((p) => p.nome).join(', ')}`) : null,
        h('button', { class: 'botao perigo pequeno', style: 'margin-left:auto', onClick: acoes.parar }, '⏹ Parar')));
    }
    if (!st.automacoes.length) {
      partes.push(h('div', { class: 'cartao vazio' },
        h('h2', {}, 'Nenhuma automação ainda'),
        h('p', {}, 'Crie a primeira: você abre o site, clica nos botões como faria normalmente e o sistema anota cada passo.'),
        h('a', { class: 'botao primario', href: '#/nova' }, '+ Criar automação')));
    } else {
      partes.push(h('div', { class: 'grade' }, st.automacoes.map(cartaoAutomacao)));
    }
    partes.push(h('h2', { style: 'margin:28px 0 12px' }, 'Últimas execuções'), tabelaExecucoes(ex));
    return partes;
  }

  function cartaoAutomacao(a) {
    const taxa = a.estatisticas.taxa;
    const ultima = a.ultima;
    return h('article', { class: 'cartao automacao' },
      h('div', { class: 'linha-titulo' }, h('h2', {}, a.nome), pilula(a.status)),
      h('dl', {},
        h('dt', {}, 'Próxima'), h('dd', {}, a.status === 'ativa' ? fmtData(a.proxima, a.fuso) : '—'),
        h('dt', {}, 'Última'), h('dd', {}, ultima
          ? h('a', { href: `#/execucao/${ultima.id}` }, `${STATUS_EXEC[ultima.status] ?? ultima.status} · ${fmtData(ultima.iniciada_em, a.fuso)}`,
            ultima.erro_tipo ? ` (${MOTIVOS[ultima.erro_tipo] ?? ultima.erro_tipo})` : '')
          : 'nunca rodou'),
        h('dt', {}, 'Sucesso'), h('dd', {}, taxa == null ? '—' : `${Math.round(taxa * 100)}% de ${a.estatisticas.total}`,
          taxa == null ? null : h('div', { class: 'barra-taxa' }, h('span', { style: `width:${Math.round(taxa * 100)}%` })))),
      h('div', { class: 'botoes' },
        h('button', { class: 'botao pequeno', onClick: () => acoes.executar(a) }, '▶ Executar'),
        h('button', { class: 'botao pequeno', onClick: () => acoes.executar(a, 'teste') }, '🧪 Testar'),
        a.status === 'ativa'
          ? h('button', { class: 'botao pequeno', onClick: () => acoes.pausar(a) }, '⏸ Pausar')
          : h('button', { class: 'botao pequeno', onClick: () => acoes.ativar(a) }, '🟢 Ativar'),
        h('a', { class: 'botao pequeno', href: `#/automacao/${a.id}` }, '✏️ Editar'),
        h('a', { class: 'botao pequeno fantasma', href: `#/historico/${a.id}` }, '🕘')));
  }

  return corpo(s, execs);
}

function tabelaExecucoes(execs) {
  if (!execs.length) return h('div', { class: 'cartao vazio' }, 'Nenhuma execução ainda.');
  return h('div', { class: 'cartao', style: 'overflow-x:auto' }, h('table', { class: 'tabela' },
    h('thead', {}, h('tr', {}, ['#', 'Quando', 'Automação', 'Modo', 'Resultado', 'Tentativas'].map((t) => h('th', {}, t)))),
    h('tbody', {}, execs.map((e) => h('tr', { class: 'clicavel', onClick: () => { location.hash = `#/execucao/${e.id}`; } },
      h('td', {}, e.id), h('td', {}, fmtData(e.iniciada_em)), h('td', {}, e.automacao_nome), h('td', {}, e.modo),
      h('td', {}, pilula(e.status, STATUS_EXEC[e.status]), e.erro_tipo ? h('div', { class: 'subtitulo' }, MOTIVOS[e.erro_tipo] ?? e.erro_tipo, e.erro_etapa ? ` · etapa ${e.erro_etapa}` : '') : null),
      h('td', {}, e.tentativas))))));
}

// ================= Tela: Histórico =================
async function telaHistorico(idAutomacao) {
  const execs = await api('GET', `/api/execucoes?limite=100${idAutomacao ? `&automacao=${idAutomacao}` : ''}`);
  recarregarTela = async () => { conteudo.replaceChildren(...(await telaHistorico(idAutomacao))); };
  return [
    h('div', { class: 'cabecalho' }, h('div', {},
      h('h1', {}, 'Histórico'),
      h('p', { class: 'subtitulo' }, idAutomacao ? `Execuções de "${execs[0]?.automacao_nome ?? `#${idAutomacao}`}"` : 'Todas as automações')),
    idAutomacao ? h('div', { class: 'acoes' }, h('a', { class: 'botao', href: '#/historico' }, 'Ver todas')) : null),
    tabelaExecucoes(execs),
  ];
}

// ================= Tela: Detalhe da execução =================
async function telaExecucao(id) {
  const e = await api('GET', `/api/execucoes/${id}`);
  recarregarTela = e.status === 'rodando' || e.status === 'na_fila' ? async () => { conteudo.replaceChildren(...(await telaExecucao(id))); } : null;
  const porTentativa = Map.groupBy ? Map.groupBy(e.etapas, (p) => p.tentativa) : e.etapas.reduce((m, p) => m.set(p.tentativa, [...(m.get(p.tentativa) ?? []), p]), new Map());
  const icone = { ok: '✔️', pulada: '⏭️', erro: '❌' };
  return [
    h('div', { class: 'cabecalho' },
      h('div', {},
        h('h1', {}, `Execução #${e.id}`),
        h('p', { class: 'subtitulo' }, h('a', { href: `#/automacao/${e.automacao_id}` }, e.automacao_nome), ` · ${e.modo} · ${fmtData(e.iniciada_em)} · duração ${fmtDuracao(e.iniciada_em, e.terminada_em)}`)),
      h('div', { class: 'acoes' }, pilula(e.status, STATUS_EXEC[e.status]))),
    e.explicacao ? h('div', { class: 'cartao secao', style: `margin-bottom:16px;${e.erro_tipo ? 'border-color:#f7c6c8' : ''}` },
      h('h3', {}, e.erro_tipo ? `📝 Por que falhou: ${MOTIVOS[e.erro_tipo] ?? e.erro_tipo}` : '📝 Explicação'),
      h('pre', { style: 'white-space:pre-wrap;font:inherit;margin:0' }, e.explicacao)) : null,
    h('div', { class: 'cartao secao' },
      e.etapas.length ? [...porTentativa].map(([t, passos]) => [
        porTentativa.size > 1 ? h('div', { class: 'grupo-tentativa' }, `Tentativa ${t}`) : null,
        h('div', { class: 'linha-tempo' }, passos.map((p) => h('div', { class: 'passo' },
          h('div', { class: 'icone' }, icone[p.resultado] ?? '•'),
          h('div', {},
            h('b', {}, p.numero ? `${p.numero}. ${ACOES[p.acao]?.rotulo ?? p.acao}` : 'Verificação final'),
            p.seletor ? h('div', { class: 'mono' }, p.seletor) : null,
            h('div', { class: 'detalhe' }, p.detalhe ?? ''),
            h('div', { class: 'detalhe' }, `${new Date(p.iniciada_em).toLocaleTimeString('pt-BR')}${p.url ? ` · ${p.url}` : ''}`)),
          p.screenshot ? h('img', { src: urlArquivo(p.screenshot), alt: 'Screenshot da etapa', loading: 'lazy', onClick: () => verImagem(urlArquivo(p.screenshot)) }) : h('span')))),
      ]) : h('p', { class: 'subtitulo' }, 'Nenhuma etapa registrada.')),
  ];
}

// ================= Editor =================
const ACOES = {
  abrir_url: { rotulo: 'Abrir página', icone: '🌐', campos: ['url'] },
  aguardar_carregamento: { rotulo: 'Esperar a página carregar', icone: '⏳', campos: ['carregamento'] },
  clicar: { rotulo: 'Clicar', icone: '👆', campos: ['seletor'] },
  clicar_duas_vezes: { rotulo: 'Clicar duas vezes (clique duplo)', icone: '👆👆', campos: ['seletor'] },
  preencher: { rotulo: 'Preencher campo', icone: '⌨️', campos: ['seletor', 'valor'] },
  selecionar: { rotulo: 'Escolher opção', icone: '📋', campos: ['seletor', 'valor'] },
  aguardar_elemento: { rotulo: 'Esperar elemento aparecer', icone: '👀', campos: ['seletor'] },
  aguardar_sumir: { rotulo: 'Esperar elemento sumir', icone: '👻', campos: ['seletor'] },
  verificar_texto: { rotulo: 'Conferir texto na página', icone: '🔎', campos: ['texto'] },
  verificar_login: { rotulo: 'Conferir se está logado', icone: '🔑', campos: [] },
  screenshot: { rotulo: 'Tirar foto da tela', icone: '📷', campos: [] },
  atualizar: { rotulo: 'Atualizar página', icone: '🔄', campos: [] },
  voltar: { rotulo: 'Voltar', icone: '⬅️', campos: [] },
  avancar: { rotulo: 'Avançar', icone: '➡️', campos: [] },
  fechar_pagina: { rotulo: 'Fechar página', icone: '✖️', campos: [] },
};
const TIPOS_CONDICAO = [
  ['elemento', 'Elemento visível (seletor)'],
  ['sem_elemento', 'Elemento NÃO visível (seletor)'],
  ['texto', 'Texto aparece na página'],
  ['url_contem', 'Endereço (URL) contém'],
];
const DIAS = [['seg', 'Seg'], ['ter', 'Ter'], ['qua', 'Qua'], ['qui', 'Qui'], ['sex', 'Sex'], ['sab', 'Sáb'], ['dom', 'Dom']];
const FUSOS = ['America/Sao_Paulo', 'America/Manaus', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Cuiaba', 'America/Rio_Branco', 'America/Noronha', 'Europe/Lisbon', 'UTC'];

function configNova() {
  return {
    nome: '', url: '',
    agenda: { dias: ['seg', 'ter', 'qua', 'qui', 'sex'], horarios: ['08:00'], fuso: 'America/Sao_Paulo', tolerancia_min: 15 },
    limites: { timeout_etapa_ms: 30000, tentativas: 3, tempo_max_execucao_ms: 600000, backoff_inicial_ms: 5000, backoff_max_ms: 120000, espera_conexao_max_ms: 600000, falhas_para_pausar: 3 },
    navegador: { visivel: true },
    etapas: [],
    sucesso_se: { texto: '' },
  };
}

// Estado do editor aberto.
let ed = null;
let grav = { ativa: false, modo: 'gravando', fonte: null };

// Monta a config final a partir do que está na tela (tira campos vazios opcionais).
function montarConfig() {
  const c = structuredClone(ed.config);
  c.etapas = ed.itens.map(({ etapa }) => {
    const e = { ...etapa };
    for (const k of ['seletor', 'texto', 'url', 'descricao']) if (e[k] === '' || e[k] == null) delete e[k];
    if (e.valor == null || (e.valor === '' && !['preencher', 'selecionar'].includes(e.acao))) delete e.valor;
    if (!e.timeout_ms) delete e.timeout_ms;
    if (e.opcional === undefined) delete e.opcional;
    for (const k of ['confirmar_com', 'ja_concluido_se']) if (!e[k] || !Object.values(e[k]).some(Boolean)) delete e[k];
    if (!e.perigosa) delete e.ja_concluido_se;
    return e;
  });
  if (c.login) {
    for (const k of ['logado_se', 'deslogado_se']) if (!c.login[k] || !Object.values(c.login[k]).some(Boolean)) delete c.login[k];
    if (!c.login.url_login) delete c.login.url_login;
  }
  if (!c.agenda.inicio) delete c.agenda.inicio;
  if (!c.agenda.fim) delete c.agenda.fim;
  return c;
}

let tempoValidar = null;
function mudou({ reconstruirEtapas = false } = {}) {
  ed.sujo = true;
  if (reconstruirEtapas) renderEtapas();
  clearTimeout(tempoValidar);
  tempoValidar = setTimeout(validar, 350);
  atualizarBarra();
}

async function validar() {
  if (!ed) return;
  try {
    const r = await api('POST', '/api/validar', { config: montarConfig() });
    ed.problemas = r.ok ? [] : r.problemas;
    ed.proxima = r.ok ? r.proxima : null;
  } catch { /* sem conexão com o painel: tenta na próxima mudança */ }
  mostrarProblemas();
  atualizarBarra();
  const p = $('#proxima-execucao');
  if (p) {
    p.className = ed.proxima ? 'destaque' : 'destaque alerta';
    p.textContent = ed.proxima ? `Próxima execução (se ativa): ${fmtData(ed.proxima, ed.config.agenda.fuso)}` : 'Sem próxima execução: confira dias, horários e datas.';
  }
}

// Marca em vermelho exatamente o campo com problema.
function mostrarProblemas() {
  document.querySelectorAll('[data-erro-de]').forEach((e) => e.remove());
  document.querySelectorAll('.com-erro').forEach((e) => e.classList.remove('com-erro'));
  for (const p of ed.problemas) {
    let caminho = p.caminho;
    let alvo = document.querySelector(`[data-caminho="${caminho}"]`);
    while (!alvo && caminho.includes('.')) {
      caminho = caminho.slice(0, caminho.lastIndexOf('.'));
      alvo = document.querySelector(`[data-caminho="${caminho}"]`);
    }
    if (!alvo) continue;
    alvo.classList.add('com-erro');
    const lugar = alvo.classList.contains('etapa') ? alvo.querySelector('.etapa-topo') : alvo;
    lugar.after(h('div', { class: 'erro-campo', 'data-erro-de': '1' }, p.mensagem));
  }
}

function traduzirCaminho(caminho) {
  return caminho.replace(/^etapas\.(\d+)/, (_, n) => `Passo ${Number(n) + 1}`)
    .replace('agenda', 'Quando').replace('sucesso_se', 'Como saber que deu certo').replace('login', 'Login')
    .replaceAll('.', ' › ') || 'Geral';
}

function atualizarBarra() {
  const estado = $('#barra-estado');
  if (!estado) return;
  const n = ed.problemas.length;
  estado.className = `estado ${n ? 'ruim' : 'ok'}`;
  estado.replaceChildren(...[
    n ? `⚠️ ${n} coisa(s) para ajustar antes de salvar (clique para ver)` : (ed.sujo ? '✔ Tudo certo. Alterações ainda não salvas.' : '✔ Salvo.'),
    n ? h('ul', { class: 'lista-problemas', hidden: !ed.verProblemas }, ed.problemas.map((p) => h('li', {}, `${traduzirCaminho(p.caminho)}: ${p.mensagem}`))) : null,
  ].filter(Boolean));
  $('#botao-salvar').disabled = !ed.sujo;
  $('#botao-salvar-testar').disabled = n > 0;
}

// ---------- Componentes do editor ----------
function campoTexto({ rotulo, caminho, valor, placeholder, tipo = 'text', aoMudar, dica }) {
  return h('div', { class: 'campo' },
    h('label', {}, rotulo),
    h('input', { type: tipo, value: valor ?? '', placeholder, 'data-caminho': caminho, onInput: (e) => { aoMudar(e.target.value); mudou(); } }),
    dica ? h('span', { class: 'subtitulo', style: 'font-size:.84rem' }, dica) : null);
}

// Editor de condição: tipo + valor. Devolve o objeto via aoMudar ({} = nenhuma).
function editorCondicao({ rotulo, condicao, caminho, aoMudar, permitirNenhuma = true, dica }) {
  const atual = Object.entries(condicao ?? {}).find(([, v]) => v !== undefined) ?? [permitirNenhuma ? '' : 'texto', ''];
  let [tipo, valor] = atual;
  const entrada = h('input', {
    type: 'text', value: valor, placeholder: tipo === 'texto' ? 'Ex.: Operação realizada' : tipo === 'url_contem' ? 'Ex.: /sucesso' : 'Ex.: #mensagem-ok',
    hidden: !tipo, onInput: (e) => { valor = e.target.value; emitir(); },
  });
  const seletor = h('select', {
    onChange: (e) => { tipo = e.target.value; entrada.hidden = !tipo; entrada.placeholder = tipo === 'texto' ? 'Ex.: Operação realizada' : tipo === 'url_contem' ? 'Ex.: /sucesso' : 'Ex.: #mensagem-ok'; emitir(); },
  }, permitirNenhuma ? h('option', { value: '', selected: !tipo }, '— nenhuma —') : null,
  TIPOS_CONDICAO.map(([v, t]) => h('option', { value: v, selected: v === tipo }, t)));
  function emitir() { aoMudar(tipo ? { [tipo]: valor } : null); mudou(); }
  return h('div', { class: 'campo', 'data-caminho': caminho },
    h('label', {}, rotulo),
    h('div', { class: 'linha' }, seletor, entrada),
    dica ? h('span', { class: 'subtitulo', style: 'font-size:.84rem' }, dica) : null);
}

function interruptor(rotulo, ligado, aoMudar) {
  return h('label', { class: 'interruptor' },
    h('input', { type: 'checkbox', checked: ligado, onChange: (e) => { aoMudar(e.target.checked); mudou(); } }), rotulo);
}

function secao(numero, titulo, dica, ...filhos) {
  const cab = h('header', {}, h('span', { class: 'numero' }, numero), h('div', {}, h('h2', {}, titulo), dica ? h('p', { class: 'dica' }, dica) : null));
  return h('section', { class: 'cartao secao' }, cab, ...filhos);
}

// ---------- Seção 1: Onde ----------
function secaoOnde() {
  return secao(1, 'Onde', 'Dê um nome e informe o endereço do site.',
    h('div', { class: 'campos' },
      campoTexto({ rotulo: 'Nome da automação', caminho: 'nome', valor: ed.config.nome, placeholder: 'Ex.: Minha tarefa diária', aoMudar: (v) => { ed.config.nome = v; } }),
      campoTexto({ rotulo: 'Endereço (URL) inicial', caminho: 'url', tipo: 'url', valor: ed.config.url, placeholder: 'https://...', aoMudar: (v) => { ed.config.url = v; } })));
}

// ---------- Seção 2: Passos + gravador ----------
function secaoPassos() {
  const area = h('div', { id: 'area-gravador' });
  const lista = h('div', { class: 'etapas', id: 'lista-etapas' });
  const adicionar = h('select', {
    class: 'botao', 'aria-label': 'Adicionar passo manualmente',
    onChange: (e) => {
      if (!e.target.value) return;
      ed.itens.push({ etapa: { acao: e.target.value, perigosa: false }, aberto: true, nova: true });
      e.target.value = '';
      mudou({ reconstruirEtapas: true });
    },
  }, h('option', { value: '' }, '+ Adicionar passo à mão...'), Object.entries(ACOES).map(([v, a]) => h('option', { value: v }, `${a.icone} ${a.rotulo}`)));

  const lim = ed.config.limites ?? (ed.config.limites = {});
  const geral = h('div', { style: 'margin-top:14px;display:grid;gap:6px' },
    interruptor('⏭ Se um passo não for encontrado na tela, pular para o próximo (todos os passos)', Boolean(lim.pular_se_nao_encontrar), (v) => {
      lim.pular_se_nao_encontrar = v;
      renderEtapas();
    }),
    h('span', { class: 'subtitulo', style: 'font-size:.84rem' },
      'Útil quando a tela muda de um dia para o outro (ex.: às vezes pede login, às vezes já está logado). O sucesso final continua sendo conferido.'));
  const s = secao(2, 'Passos', 'O jeito mais fácil: clique em "Gravar no site" e use o site normalmente. Cada clique vira um passo.',
    area, lista, h('div', { class: 'adicionar-etapa' }, adicionar), geral);
  s.dataset.caminho = 'etapas';
  return s;
}

function renderGravador() {
  const area = $('#area-gravador');
  if (!area) return;
  if (!grav.ativa) {
    area.replaceChildren(...[
      h('div', { class: 'linha', style: 'margin-bottom:12px' },
        h('button', { class: 'botao gravar', onClick: iniciarGravacao }, '🔴 Gravar no site'),
        h('span', { class: 'subtitulo' }, 'Abre o navegador no computador, já com o seu login salvo.')),
      ed.itens.length ? null : h('div', { class: 'explica-gravador' },
        h('div', {}, h('b', {}, '1. Gravar'), 'Clique nos botões e preencha os campos como sempre. Cada ação vira um passo aqui.'),
        h('div', {}, h('b', {}, '2. 🎯 Marcar elemento'), 'Clique num elemento para esperar por ele, conferir um texto ou dizer "isso prova que deu certo". Nesse modo o clique não acontece no site.'),
        h('div', {}, h('b', {}, '3. ⏸ Pausar'), 'Navegue livremente sem gravar (por exemplo, para fazer login).')),
    ].filter(Boolean));
    return;
  }
  const botaoModo = (m, t) => h('button', { class: grav.modo === m ? 'ligado' : '', onClick: () => trocarModo(m) }, t);
  area.replaceChildren(h('div', { class: 'gravando', style: 'margin-bottom:12px' },
    h('span', { class: 'ponto' }), h('strong', {}, 'Gravando'),
    h('span', { class: 'subtitulo' }, 'Use o navegador que abriu no computador.'),
    h('div', { class: 'segmentado', style: 'margin-left:auto' },
      botaoModo('gravando', '● Gravar'), botaoModo('marcar', '🎯 Marcar elemento'), botaoModo('pausado', '⏸ Pausar')),
    h('button', { class: 'botao pequeno', onClick: pararGravacao }, '⏹ Terminar')));
}

const iniciarGravacao = tentar(async () => {
  if (!/^https?:\/\//.test(ed.config.url)) {
    avisar('Preencha a URL inicial (passo 1) antes de gravar.', 'erro');
    document.querySelector('[data-caminho="url"]')?.focus();
    return;
  }
  // Abre o canal de eventos ANTES de iniciar, para não perder o primeiro passo.
  grav.fonte?.close();
  grav.fonte = new EventSource('/api/gravacao/eventos');
  grav.fonte.onmessage = (m) => receberGravacao(JSON.parse(m.data));
  try {
    await api('POST', '/api/gravacao/iniciar', { url: ed.config.url });
  } catch (e) {
    grav.fonte.close();
    throw e;
  }
  grav.ativa = true;
  grav.modo = 'gravando';
  renderGravador();
  atualizarIndicador();
  avisar('Navegador aberto no computador. Pode começar!', 'ok');
});

const pararGravacao = tentar(async () => { await api('POST', '/api/gravacao/parar'); });
const trocarModo = tentar(async (m) => { await api('POST', '/api/gravacao/modo', { modo: m }); grav.modo = m; renderGravador(); });

function receberGravacao(ev) {
  if (!ed) return;
  if (ev.tipo === 'etapa') {
    // A primeira etapa "abrir página" só entra se a lista estiver vazia.
    if (ev.etapa.acao === 'abrir_url' && ed.itens.length) return;
    // Clique duplo: tira os cliques simples no mesmo elemento que vieram logo antes.
    if (ev.etapa.acao === 'clicar_duas_vezes') {
      for (let n = 0; n < 2 && ed.itens.at(-1)?.etapa.acao === 'clicar' && ed.itens.at(-1).etapa.seletor === ev.etapa.seletor; n++) ed.itens.pop();
    }
    const anterior = ed.itens.at(-1);
    // Digitou de novo no mesmo campo: atualiza o passo em vez de criar outro.
    if (ev.etapa.acao === 'preencher' && anterior?.etapa.acao === 'preencher' && anterior.etapa.seletor === ev.etapa.seletor) {
      anterior.etapa.valor = ev.etapa.valor;
    } else {
      ed.itens.push({ etapa: { perigosa: false, ...ev.etapa }, miniatura: ev.miniatura, candidatos: ev.candidatos, aviso: ev.aviso, descricao: ev.descricao, nova: true });
    }
    mudou({ reconstruirEtapas: true });
    $('#lista-etapas')?.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } else if (ev.tipo === 'sucesso') {
    ed.config.sucesso_se = ev.condicao;
    reconstruirSecao('secao-sucesso', secaoSucesso);
    mudou();
    avisar('Condição de sucesso definida pelo elemento que você marcou.', 'ok');
  } else if (ev.tipo === 'login') {
    ed.config.login = { ...(ed.config.login ?? {}), logado_se: ev.condicao };
    reconstruirSecao('secao-login', secaoLogin);
    mudou();
    avisar('Prova de login definida.', 'ok');
  } else if (ev.tipo === 'aviso') {
    avisar(ev.texto);
  } else if (ev.tipo === 'modo') {
    grav.modo = ev.modo;
    renderGravador();
  } else if (ev.tipo === 'encerrada') {
    grav.ativa = false;
    grav.fonte?.close();
    renderGravador();
    atualizarIndicador();
    avisar(`${ev.motivo}. Confira os passos e salve.`);
  }
}

function resumoEtapa(e) {
  switch (e.acao) {
    case 'abrir_url': return e.url || 'página inicial';
    case 'preencher': return `${e.seletor ?? '?'} ← "${e.valor ?? ''}"`;
    case 'selecionar': return `${e.seletor ?? '?'} → "${e.valor ?? ''}"`;
    case 'verificar_texto': return `"${e.texto ?? ''}"`;
    case 'aguardar_carregamento': return e.valor ?? 'load';
    default: return e.seletor ?? '';
  }
}

let arrastando = null;
function renderEtapas() {
  const lista = $('#lista-etapas');
  if (!lista) return;
  if (!ed.itens.length) {
    lista.replaceChildren(h('p', { class: 'subtitulo' }, 'Nenhum passo ainda.'));
    return;
  }
  lista.replaceChildren(...ed.itens.map((item, i) => cartaoEtapa(item, i)));
  ed.itens.forEach((it) => { it.nova = false; });
  mostrarProblemas();
}

function cartaoEtapa(item, i) {
  const e = item.etapa;
  const def = ACOES[e.acao] ?? { rotulo: e.acao, icone: '•', campos: [] };
  const mover = (para) => {
    if (para < 0 || para >= ed.itens.length) return;
    const [x] = ed.itens.splice(i, 1);
    ed.itens.splice(para, 0, x);
    mudou({ reconstruirEtapas: true });
  };

  const topo = h('div', { class: 'etapa-topo', onClick: (ev) => { if (ev.target.closest('button, img, .alca')) return; item.aberto = !item.aberto; renderEtapas(); } },
    h('span', { class: 'alca', title: 'Arraste para reordenar', 'aria-hidden': 'true', onMousedown: (ev) => { ev.currentTarget.closest('.etapa').draggable = true; } }, '⋮⋮'),
    h('span', { class: 'etapa-num' }, i + 1),
    item.miniatura ? h('img', { class: 'miniatura', src: urlArquivo(item.miniatura), alt: '', onClick: () => verImagem(urlArquivo(item.miniatura)) }) : null,
    h('div', { class: 'etapa-resumo' },
      h('b', {}, `${def.icone} ${def.rotulo}`),
      h('span', { class: 'mono', title: resumoEtapa(e) }, resumoEtapa(e) || (item.descricao ?? ''))),
    h('div', { class: 'etapa-marcas' },
      e.perigosa ? h('span', { class: 'pilula pausada', title: 'Protegida contra repetição' }, '🛡') : null,
      ACOES[e.acao]?.campos.includes('seletor') && (e.opcional ?? ed.config.limites?.pular_se_nao_encontrar)
        ? h('span', { class: 'pilula desativada', title: 'Se não encontrar, pula para o próximo passo' }, '⏭ opcional') : null,
      e.confirmar_com && Object.values(e.confirmar_com).some(Boolean) ? h('span', { class: 'pilula ativa', title: 'Confere o resultado' }, '✔') : null,
      item.aviso ? h('span', { class: 'pilula pausada', title: item.aviso }, '⚠') : null),
    h('button', { class: 'botao fantasma icone', title: 'Subir', 'aria-label': 'Subir passo', onClick: () => mover(i - 1) }, '↑'),
    h('button', { class: 'botao fantasma icone', title: 'Descer', 'aria-label': 'Descer passo', onClick: () => mover(i + 1) }, '↓'),
    h('button', { class: 'botao fantasma icone', title: 'Remover', 'aria-label': 'Remover passo', onClick: () => { ed.itens.splice(i, 1); mudou({ reconstruirEtapas: true }); } }, '🗑'));

  const cartao = h('div', {
    class: `etapa${item.nova ? ' nova' : ''}`, 'data-caminho': `etapas.${i}`,
    onDragstart: (ev) => { arrastando = i; ev.currentTarget.classList.add('arrastando'); ev.dataTransfer.effectAllowed = 'move'; },
    onDragend: (ev) => { ev.currentTarget.classList.remove('arrastando'); ev.currentTarget.draggable = false; arrastando = null; },
    onDragover: (ev) => { ev.preventDefault(); ev.currentTarget.classList.add('alvo-soltar'); },
    onDragleave: (ev) => ev.currentTarget.classList.remove('alvo-soltar'),
    onDrop: (ev) => {
      ev.preventDefault();
      if (arrastando === null || arrastando === i) return;
      const [x] = ed.itens.splice(arrastando, 1);
      ed.itens.splice(i, 0, x);
      mudou({ reconstruirEtapas: true });
    },
  }, topo);

  if (item.aberto) cartao.append(corpoEtapa(item, i, def));
  return cartao;
}

function corpoEtapa(item, i, def) {
  const e = item.etapa;
  const caminho = (c) => `etapas.${i}.${c}`;
  const partes = [];
  if (item.aviso) partes.push(h('p', { class: 'etapa-aviso' }, `⚠ ${item.aviso}`));

  partes.push(h('div', { class: 'campos' }, h('div', { class: 'campo' },
    h('label', {}, 'Tipo de passo'),
    h('select', { onChange: (ev) => { e.acao = ev.target.value; mudou({ reconstruirEtapas: true }); } },
      Object.entries(ACOES).map(([v, a]) => h('option', { value: v, selected: v === e.acao }, `${a.icone} ${a.rotulo}`))))));

  const campos = [];
  if (def.campos.includes('seletor')) campos.push(campoSeletor(item, caminho('seletor')));
  if (def.campos.includes('valor')) {
    campos.push(campoTexto({
      rotulo: e.acao === 'selecionar' ? 'Opção a escolher (texto ou valor)' : 'Texto a digitar', caminho: caminho('valor'), valor: e.valor,
      aoMudar: (v) => { e.valor = v; }, dica: e.acao === 'preencher' ? 'Nunca coloque senhas aqui: use o login manual.' : null,
    }));
  }
  if (def.campos.includes('texto')) campos.push(campoTexto({ rotulo: 'Texto que precisa aparecer', caminho: caminho('texto'), valor: e.texto, aoMudar: (v) => { e.texto = v; } }));
  if (def.campos.includes('url')) campos.push(campoTexto({ rotulo: 'URL (vazio = endereço inicial)', caminho: caminho('url'), tipo: 'url', valor: e.url, placeholder: ed.config.url, aoMudar: (v) => { e.url = v; } }));
  if (def.campos.includes('carregamento')) {
    campos.push(h('div', { class: 'campo' }, h('label', {}, 'Esperar até'),
      h('select', { onChange: (ev) => { e.valor = ev.target.value; mudou(); } },
        [['load', 'A página terminar de carregar'], ['domcontentloaded', 'O conteúdo aparecer (mais rápido)'], ['networkidle', 'A rede ficar quieta (sites que carregam aos poucos)']]
          .map(([v, t]) => h('option', { value: v, selected: (e.valor ?? 'load') === v }, t)))));
  }
  if (campos.length) partes.push(h('div', { class: 'campos' }, campos));

  if (def.campos.includes('seletor')) {
    partes.push(h('div', { style: 'margin:4px 0 8px' }, interruptor('⏭ Se não encontrar este elemento, pular para o próximo passo',
      e.opcional ?? Boolean(ed.config.limites?.pular_se_nao_encontrar), (v) => { e.opcional = v; renderEtapas(); })));
  }
  partes.push(h('details', { class: 'avancado', open: Boolean(e.confirmar_com || e.perigosa || e.timeout_ms) },
    h('summary', {}, 'Conferência e proteção'),
    h('div', { class: 'campos' },
      editorCondicao({
        rotulo: 'Depois deste passo, confirmar que...', condicao: e.confirmar_com, caminho: caminho('confirmar_com'),
        aoMudar: (c) => { e.confirmar_com = c; }, dica: 'Recomendado em cliques importantes: o passo só conta se isso aparecer.',
      }),
      campoTexto({
        rotulo: 'Tempo máximo deste passo (segundos)', caminho: caminho('timeout_ms'), tipo: 'number',
        valor: e.timeout_ms ? e.timeout_ms / 1000 : '', placeholder: `padrão: ${(ed.config.limites?.timeout_etapa_ms ?? 30000) / 1000}`,
        aoMudar: (v) => { e.timeout_ms = v ? Math.round(Number(v) * 1000) : undefined; },
      })),
    h('div', { style: 'display:grid;gap:12px' },
      interruptor('🛡 Proteger contra repetição (ex.: confirmar pagamento, enviar pedido)', e.perigosa, (v) => {
        e.perigosa = v;
        if (v && !e.ja_concluido_se) e.ja_concluido_se = { texto: '' };
        renderEtapas();
      }),
      e.perigosa ? editorCondicao({
        rotulo: 'Pular este passo se já aparecer...', condicao: e.ja_concluido_se, caminho: caminho('ja_concluido_se'), permitirNenhuma: false,
        aoMudar: (c) => { e.ja_concluido_se = c; }, dica: 'Se o sistema precisar tentar de novo, ele confere isso antes e não clica duas vezes.',
      }) : null)));

  return h('div', { class: 'etapa-corpo' }, partes);
}

function campoSeletor(item, caminho) {
  const e = item.etapa;
  const resultado = h('span', { class: 'resultado-teste', role: 'status' });
  const entrada = h('input', {
    type: 'text', class: 'mono', value: e.seletor ?? '', placeholder: 'Ex.: #botao-enviar', 'data-caminho': caminho,
    onInput: (ev) => { e.seletor = ev.target.value; resultado.textContent = ''; mudou(); },
  });
  const testar = tentar(async () => {
    if (!entrada.value.trim()) return;
    resultado.className = 'resultado-teste';
    resultado.textContent = 'Testando...';
    try {
      const r = await api('POST', '/api/seletor/testar', { seletor: entrada.value, url: ed.config.url });
      const onde = r.onde === 'gravacao' ? 'na página aberta' : 'na URL inicial';
      if (r.qtd === 1) { resultado.className = 'resultado-teste ok'; resultado.textContent = `✔ Encontrou 1 elemento ${onde}${r.visivel ? '' : ' (mas está escondido)'}`; }
      else if (r.qtd === 0) { resultado.className = 'resultado-teste ruim'; resultado.textContent = `✖ Não encontrou ${onde}${r.onde === 'url' ? '. Se o elemento fica numa página seguinte, teste durante a gravação.' : ''}`; }
      else { resultado.className = 'resultado-teste meio'; resultado.textContent = `⚠ Encontrou ${r.qtd} elementos ${onde}: precisa ser só um`; }
    } catch (err) {
      resultado.className = 'resultado-teste ruim';
      resultado.textContent = err.message;
    }
  });
  const outras = (item.candidatos ?? []).length > 1 ? h('select', {
    'aria-label': 'Outras opções de seletor',
    onChange: (ev) => { if (!ev.target.value) return; e.seletor = ev.target.value; entrada.value = ev.target.value; ev.target.value = ''; mudou({ reconstruirEtapas: true }); },
  }, h('option', { value: '' }, 'Outras opções...'),
  item.candidatos.map((c) => h('option', { value: c.seletor }, `${c.qtd === 1 ? '✔ único' : `⚠ ${c.qtd} elementos`} · ${c.tipo} · ${c.seletor}`))) : null;

  return h('div', { class: 'campo', style: 'grid-column:1/-1' },
    h('label', {}, 'Elemento (seletor)'),
    h('div', { class: 'linha' }, entrada, h('button', { class: 'botao pequeno', type: 'button', onClick: testar }, '🎯 Testar')),
    outras, resultado);
}

// ---------- Seção 3: Sucesso ----------
function secaoSucesso() {
  const s = secao(3, 'Como saber que deu certo', 'Obrigatório: o sistema só considera sucesso se isso aparecer no final. Dica: na gravação, use 🎯 Marcar elemento → "Isto prova que deu certo".',
    editorCondicao({ rotulo: 'No final, precisa aparecer...', condicao: ed.config.sucesso_se, caminho: 'sucesso_se', permitirNenhuma: false, aoMudar: (c) => { ed.config.sucesso_se = c ?? {}; } }));
  s.id = 'secao-sucesso';
  return s;
}

// ---------- Seção 4: Quando ----------
function secaoQuando() {
  const ag = ed.config.agenda;
  const dias = h('div', { class: 'chips', 'data-caminho': 'agenda.dias' });
  const desenharDias = () => dias.replaceChildren(
    ...DIAS.map(([v, t]) => h('button', {
      type: 'button', class: `chip${ag.dias.includes(v) ? ' ligado' : ''}`, 'aria-pressed': String(ag.dias.includes(v)),
      onClick: () => { ag.dias = ag.dias.includes(v) ? ag.dias.filter((d) => d !== v) : DIAS.map(([d]) => d).filter((d) => d === v || ag.dias.includes(d)); desenharDias(); mudou(); },
    }, t)),
    h('button', { type: 'button', class: 'botao fantasma pequeno', onClick: () => { ag.dias = ['seg', 'ter', 'qua', 'qui', 'sex']; desenharDias(); mudou(); } }, 'Dias úteis'),
    h('button', { type: 'button', class: 'botao fantasma pequeno', onClick: () => { ag.dias = DIAS.map(([d]) => d); desenharDias(); mudou(); } }, 'Todos'));
  desenharDias();

  const horarios = h('div', { class: 'chips', 'data-caminho': 'agenda.horarios' });
  const novoHorario = h('input', { type: 'time', value: '09:00', style: 'width:auto' });
  const desenharHorarios = () => horarios.replaceChildren(
    ...ag.horarios.map((hr) => h('span', { class: 'chip-horario' }, hr,
      h('button', { type: 'button', 'aria-label': `Remover ${hr}`, onClick: () => { ag.horarios = ag.horarios.filter((x) => x !== hr); desenharHorarios(); mudou(); } }, '×'))),
    h('span', { class: 'linha' }, novoHorario, h('button', {
      type: 'button', class: 'botao pequeno',
      onClick: () => { if (novoHorario.value && !ag.horarios.includes(novoHorario.value)) { ag.horarios = [...ag.horarios, novoHorario.value].sort(); desenharHorarios(); mudou(); } },
    }, '+ Horário')));
  desenharHorarios();

  const fusos = FUSOS.includes(ag.fuso) ? FUSOS : [ag.fuso, ...FUSOS];
  return secao(4, 'Quando', 'Dias e horários em que roda sozinho (quando estiver ativa).',
    h('div', { class: 'campo' }, h('span', { class: 'rotulo' }, 'Dias da semana'), dias),
    h('div', { class: 'campo' }, h('span', { class: 'rotulo' }, 'Horários'), horarios),
    h('div', { class: 'campos' },
      h('div', { class: 'campo' }, h('label', {}, 'Fuso horário'),
        h('select', { 'data-caminho': 'agenda.fuso', onChange: (e) => { ag.fuso = e.target.value; mudou(); } }, fusos.map((f) => h('option', { value: f, selected: f === ag.fuso }, f)))),
      campoTexto({ rotulo: 'Começa em (opcional)', caminho: 'agenda.inicio', tipo: 'date', valor: ag.inicio, aoMudar: (v) => { ag.inicio = v || undefined; } }),
      campoTexto({ rotulo: 'Termina em (opcional)', caminho: 'agenda.fim', tipo: 'date', valor: ag.fim, aoMudar: (v) => { ag.fim = v || undefined; } }),
      campoTexto({
        rotulo: 'Tolerância de atraso (minutos)', caminho: 'agenda.tolerancia_min', tipo: 'number', valor: ag.tolerancia_min ?? 15,
        aoMudar: (v) => { ag.tolerancia_min = Number(v); }, dica: 'Se o PC estava desligado no horário, ainda roda até este atraso.',
      })),
    h('p', { id: 'proxima-execucao', class: 'destaque' }, '...'));
}

// ---------- Seção 5: Login e avançado ----------
function secaoLogin() {
  const c = ed.config;
  const temLogin = Boolean(c.login);
  const lim = c.limites ?? (c.limites = {});
  const blocoLogin = temLogin ? h('div', { class: 'campos' },
    editorCondicao({
      rotulo: 'Prova de que estou logado', condicao: c.login.logado_se, caminho: 'login.logado_se', aoMudar: (x) => { c.login.logado_se = x ?? undefined; },
      dica: 'Ex.: o elemento do seu avatar/menu. Na gravação: 🎯 Marcar → "Isto só aparece quando estou logado".',
    }),
    editorCondicao({ rotulo: 'Sinal de que caiu no login (opcional)', condicao: c.login.deslogado_se, caminho: 'login.deslogado_se', aoMudar: (x) => { c.login.deslogado_se = x ?? undefined; }, dica: 'Ex.: URL contém /login' }),
    campoTexto({ rotulo: 'Página de login (opcional)', caminho: 'login.url_login', tipo: 'url', valor: c.login.url_login, aoMudar: (v) => { c.login.url_login = v; } }),
    ed.id ? h('div', { class: 'campo' }, h('span', { class: 'rotulo' }, 'Sessão'), h('div', { class: 'linha' },
      h('button', { class: 'botao pequeno', type: 'button', onClick: tentar(async () => { await api('POST', `/api/automacoes/${ed.id}/login`); avisar('Navegador aberto no computador: faça login lá.', 'ok'); }) }, '🔑 Fazer login agora'),
      h('button', { class: 'botao pequeno', type: 'button', onClick: tentar(async () => { avisar('Conferindo...'); const r = await api('POST', `/api/automacoes/${ed.id}/sessao`); avisar(`${r.estado === 'logado' ? '✅ Logado' : r.estado === 'deslogado' ? '🔒 Não está logado' : '⚠️ Erro'}: ${r.detalhe}`, r.estado === 'logado' ? 'ok' : 'erro'); }) }, 'Conferir sessão'))) : null) : null;

  const numero = (rotulo, caminho, valorMs, divisor, aoMudar, dica) => campoTexto({ rotulo, caminho, tipo: 'number', valor: valorMs / divisor, aoMudar: (v) => aoMudar(Math.round(Number(v) * divisor)), dica });

  const s = secao(5, 'Login e opções avançadas', null,
    interruptor('Este site exige login', temLogin, (v) => { c.login = v ? { logado_se: { elemento: '' } } : undefined; if (!v) delete c.login; reconstruirSecao('secao-login', secaoLogin); }),
    blocoLogin,
    h('details', { class: 'avancado' }, h('summary', {}, 'Tentativas, tempos e navegador'),
      h('div', { class: 'campos' },
        numero('Tempo máximo por passo (s)', 'limites.timeout_etapa_ms', lim.timeout_etapa_ms ?? 30000, 1000, (v) => { lim.timeout_etapa_ms = v; }),
        campoTexto({ rotulo: 'Tentativas em caso de falha', caminho: 'limites.tentativas', tipo: 'number', valor: lim.tentativas ?? 3, aoMudar: (v) => { lim.tentativas = Number(v); } }),
        numero('Tempo máximo da execução (min)', 'limites.tempo_max_execucao_ms', lim.tempo_max_execucao_ms ?? 600000, 60000, (v) => { lim.tempo_max_execucao_ms = v; }),
        numero('Esperar a internet voltar até (min)', 'limites.espera_conexao_max_ms', lim.espera_conexao_max_ms ?? 600000, 60000, (v) => { lim.espera_conexao_max_ms = v; }),
        campoTexto({ rotulo: 'Máximo de passos pulados seguidos', caminho: 'limites.max_passos_pulados', tipo: 'number', valor: lim.max_passos_pulados ?? 2, aoMudar: (v) => { lim.max_passos_pulados = Number(v); } }),
        campoTexto({ rotulo: 'Pausar sozinha após N falhas seguidas', caminho: 'limites.falhas_para_pausar', tipo: 'number', valor: lim.falhas_para_pausar ?? 3, aoMudar: (v) => { lim.falhas_para_pausar = Number(v); } })),
      h('div', { style: 'margin-top:12px' }, interruptor('Mostrar o navegador enquanto executa', c.navegador?.visivel ?? true, (v) => { c.navegador = { ...(c.navegador ?? {}), visivel: v }; }))),
    ed.id && ed.versoes?.length > 1 ? h('details', { class: 'avancado' }, h('summary', {}, `Versões anteriores (${ed.versoes.length})`),
      h('div', { style: 'display:grid;gap:6px' }, ed.versoes.slice(1, 15).map((v) => h('div', { class: 'linha' },
        h('span', {}, `v${v.versao} · ${fmtData(v.criada_em)} · ${v.origem}`),
        h('button', {
          class: 'botao pequeno', type: 'button',
          onClick: tentar(async () => {
            if (!(await confirmar(`Voltar para a configuração da v${v.versao}? (Vira uma versão nova; nada se perde.)`, { ok: 'Restaurar' }))) return;
            await api('POST', `/api/automacoes/${ed.id}/restaurar`, { versao: v.versao });
            ed.sujo = false;
            avisar('Versão restaurada.', 'ok');
            rotear();
          }),
        }, 'Restaurar'))))) : null);
  s.id = 'secao-login';
  return s;
}

function reconstruirSecao(id, fn) {
  const antiga = document.getElementById(id);
  if (antiga) antiga.replaceWith(fn());
  mostrarProblemas();
}

// ---------- Salvar ----------
async function salvar({ testar = false } = {}) {
  const config = montarConfig();
  try {
    const salva = ed.id ? await api('PUT', `/api/automacoes/${ed.id}`, { config }) : await api('POST', '/api/automacoes', { config });
    ed.sujo = false;
    avisar(`Salvo (v${salva.versao}).`, 'ok');
    if (testar) {
      const r = await api('POST', `/api/automacoes/${salva.id}/executar`, { modo: 'teste' });
      avisar(r.ok ? 'Teste iniciado: o navegador vai abrir no computador. Acompanhe no histórico.' : r.motivo, r.ok ? 'ok' : 'erro');
    }
    if (!ed.id) { location.hash = `#/automacao/${salva.id}`; return; }
    ed.versoes = (await api('GET', `/api/automacoes/${salva.id}`)).versoes;
    atualizarBarra();
  } catch (e) {
    if (e.dados?.problemas) { ed.problemas = e.dados.problemas; ed.verProblemas = true; mostrarProblemas(); atualizarBarra(); }
    avisar(e.message, 'erro');
  }
}

async function telaEditor(id) {
  recarregarTela = null;
  let dados = null;
  if (id) dados = await api('GET', `/api/automacoes/${id}`);
  const config = dados ? structuredClone(dados.config) : configNova();
  ed = {
    id: dados?.id ?? null, status: dados?.status, versoes: dados?.versoes ?? [], config,
    itens: config.etapas.map((etapa) => ({ etapa: { ...etapa } })),
    sujo: false, problemas: [], proxima: null, verProblemas: false,
  };
  if (!id) ed.itens = [];

  const titulo = h('div', {},
    h('h1', {}, dados ? dados.nome : 'Nova automação'),
    h('p', { class: 'subtitulo' }, dados ? ['Versão ', String(dados.versao), ' · ', pilula(dados.status)] : 'Siga os 5 blocos abaixo. O que estiver errado fica marcado em vermelho.'));
  const acoesTopo = dados ? h('div', { class: 'acoes' },
    dados.status === 'ativa'
      ? h('button', { class: 'botao', onClick: async () => { await acoes.pausar(dados); rotear(); } }, '⏸ Pausar')
      : h('button', { class: 'botao', onClick: async () => { if (ed.sujo) return avisar('Salve antes de ativar.', 'erro'); await acoes.ativar(dados); rotear(); } }, '🟢 Ativar'),
    h('a', { class: 'botao', href: `/api/automacoes/${dados.id}/yaml`, download: `${dados.nome}.yaml` }, '📤 Exportar'),
    h('a', { class: 'botao', href: `#/historico/${dados.id}` }, '🕘 Histórico')) : null;

  const barra = h('div', { class: 'barra-salvar' }, h('div', {},
    h('div', { id: 'barra-estado', class: 'estado', onClick: () => { ed.verProblemas = !ed.verProblemas; atualizarBarra(); } }),
    dados ? h('button', { class: 'botao fantasma', onClick: async () => { if (!ed.sujo || await confirmar('Descartar as alterações não salvas?', { ok: 'Descartar', perigo: true })) { ed.sujo = false; rotear(); } } }, 'Descartar') : null,
    h('button', { id: 'botao-salvar-testar', class: 'botao', onClick: () => salvar({ testar: true }) }, '🧪 Salvar e testar'),
    h('button', { id: 'botao-salvar', class: 'botao primario', onClick: () => salvar() }, '💾 Salvar')));

  const tela = [
    h('div', { class: 'cabecalho' }, titulo, acoesTopo),
    h('div', { class: 'editor' }, secaoOnde(), secaoPassos(), secaoSucesso(), secaoQuando(), secaoLogin()),
    barra,
  ];
  return tela;
}

// ================= Rotas =================
async function rotear() {
  const hash = location.hash || '#/';
  const [, rota, param] = hash.match(/^#\/([^/]*)\/?(.*)$/) ?? [];
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('ativo',
    (a.dataset.nav === 'painel' && !rota) || a.dataset.nav === rota));
  recarregarTela = null;
  try {
    let tela;
    if (rota === 'nova') tela = await telaEditor(null);
    else if (rota === 'automacao') tela = await telaEditor(Number(param));
    else if (rota === 'execucao') tela = await telaExecucao(Number(param));
    else if (rota === 'historico') tela = await telaHistorico(param ? Number(param) : null);
    else tela = await telaPainel();
    if (!['nova', 'automacao'].includes(rota)) ed = null;
    conteudo.replaceChildren(...[tela].flat());
    // O editor desenha algumas partes depois de estar na página.
    if (ed && ['nova', 'automacao'].includes(rota)) { renderGravador(); renderEtapas(); atualizarBarra(); validar(); }
    window.scrollTo(0, 0);
  } catch (e) {
    if (e.message !== 'Entre com a senha') conteudo.replaceChildren(h('div', { class: 'cartao vazio' }, h('h2', {}, 'Não foi possível abrir'), h('p', {}, e.message), h('a', { class: 'botao', href: '#/' }, 'Voltar ao painel')));
  }
}

// Avisa antes de sair do editor com alterações não salvas (e encerra a gravação).
let hashAnterior = location.hash;
window.addEventListener('hashchange', async () => {
  if (ed?.sujo && !(await confirmar('Há alterações não salvas neste editor. Sair mesmo assim?', { ok: 'Sair sem salvar', perigo: true }))) {
    history.replaceState(null, '', hashAnterior);
    return;
  }
  if (grav.ativa && ed) await pararGravacao();
  hashAnterior = location.hash;
  rotear();
});
window.addEventListener('beforeunload', (e) => { if (ed?.sujo) e.preventDefault(); });

async function iniciar() {
  const eu = await fetch('/api/eu').then((r) => r.json());
  if (eu.precisaSenha && !eu.logado) return telaLogin();
  document.querySelector('.topo nav').hidden = false;
  const sair = $('#botao-sair');
  sair.hidden = !eu.precisaSenha;
  sair.onclick = async () => { await api('POST', '/api/sair'); location.reload(); };
  ligarEventos();
  atualizarIndicador();
  return rotear();
}
iniciar();
