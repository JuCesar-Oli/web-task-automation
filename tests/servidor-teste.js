// Um "site falso" local para testar o motor sem depender da internet.
// Cada página simula uma situação real: elemento lento, botão desabilitado,
// seletor ambíguo, login exigido, servidor com erro.
import http from 'node:http';

const html = (corpo, script = '') => `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Teste</title></head>
<body>${corpo}<script>${script}</script></body></html>`;

const paginas = {
  // Fluxo completo: botão inicial demora a aparecer; o de confirmar começa desabilitado.
  '/fluxo': (url) => html(`
    <h1>Fluxo</h1>
    <div id="area"></div>
    <p>Cliques em confirmar: <span id="contador">0</span></p>
    <div id="msg">${url.searchParams.has('feito') ? 'Operação realizada' : ''}</div>
    <input id="nome"> <select id="cor"><option value="az">Azul</option><option value="vm">Vermelho</option></select>`, `
    setTimeout(() => {
      const b = document.createElement('button');
      b.id = 'botao-inicial'; b.textContent = 'Começar';
      b.onclick = () => {
        const c = document.createElement('button');
        c.id = 'confirmar'; c.textContent = 'Confirmar'; c.disabled = true;
        c.onclick = () => {
          document.getElementById('contador').textContent = +document.getElementById('contador').textContent + 1;
          setTimeout(() => { document.getElementById('msg').textContent = 'Operação realizada'; }, 300);
        };
        document.getElementById('area').append(c);
        setTimeout(() => { c.disabled = false; }, 500);
      };
      document.getElementById('area').append(b);
    }, 600);`),

  '/ambiguo': () => html('<button class="btn">A</button><button class="btn">B</button>'),
  '/desabilitado': () => html('<button id="botao" disabled>Não clica</button>'),
  // Site lento: depois de "Entrar", o menu leva 2,5s para aparecer.
  '/lento': () => html(`<button id="entrar"><span>Entrar</span></button><div id="area"></div>`, `
    document.getElementById('entrar').onclick = () => setTimeout(() => {
      document.getElementById('area').innerHTML = '<div id="menu-relatorios">Relatórios</div>';
      document.getElementById('menu-relatorios').onclick = () => setTimeout(() => {
        document.getElementById('area').insertAdjacentHTML('beforeend', '<a id="gerar">Gerar relatório</a>');
        document.getElementById('gerar').onclick = () => document.getElementById('area').insertAdjacentHTML('beforeend', '<p>Relatório gerado</p>');
      }, 1500);
    }, 2500);`),
  '/sem-efeito': () => html('<button id="botao">Clique (não faz nada)</button>'),

  // Área protegida: sem o cookie de sessão, redireciona para o login.
  '/protegida': (url, req) => (/sessao=ok/.test(req.headers.cookie ?? '')
    ? html('<div id="menu-usuario">Olá!</div><button id="acao">Fazer</button><div id="msg"></div>',
      `document.getElementById('acao').onclick = () => { document.getElementById('msg').textContent = 'Feito'; };`)
    : { redirecionar: '/login' }),
  '/login': () => html('<h1>Faça login</h1><form action="/entrar"><input id="usuario" placeholder="qualquer coisa"> <button id="entrar">Entrar</button></form>'),
  // Simula você fazendo login manual: grava o cookie (dura 1 dia) no perfil.
  '/entrar': () => ({ redirecionar: '/protegida', cookie: 'sessao=ok; Max-Age=86400; Path=/' }),
};

export async function iniciarServidorTeste(porta = 0) {
  // Contadores de visitas por "chave": permitem páginas que falham nas primeiras vezes.
  const visitas = new Map();
  const visitar = (url) => {
    const chave = url.pathname + (url.searchParams.get('chave') ?? '');
    const n = (visitas.get(chave) ?? 0) + 1;
    visitas.set(chave, n);
    return n;
  };
  const paginaPronta = html('<button id="botao">Fazer</button><div id="msg"></div>',
    `document.getElementById('botao').onclick = () => { document.getElementById('msg').textContent = 'Pronto'; };`);

  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    // /instavel?falhas=N: responde 500 nas N primeiras visitas, depois funciona.
    if (url.pathname === '/instavel') {
      const falhar = visitar(url) <= Number(url.searchParams.get('falhas') ?? 1);
      res.writeHead(falhar ? 500 : 200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(falhar ? '<h1>Erro interno</h1>' : paginaPronta);
    }
    // /trava: na 1ª visita o botão fica desabilitado para sempre; depois funciona.
    if (url.pathname === '/trava') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(visitar(url) === 1 ? html('<button id="botao" disabled>Travado</button>') : paginaPronta);
    }
    if (url.pathname === '/erro500') {
      res.writeHead(500, { 'content-type': 'text/html' });
      return res.end('<h1>Erro interno</h1>');
    }
    const pagina = paginas[url.pathname];
    if (!pagina) { res.writeHead(404); return res.end('não existe'); }
    const r = pagina(url, req);
    if (typeof r === 'object') {
      const cab = { location: r.redirecionar };
      if (r.cookie) cab['set-cookie'] = r.cookie;
      res.writeHead(302, cab);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(r);
  });
  await new Promise((ok) => servidor.listen(porta, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${servidor.address().port}`;
  return { base, fechar: () => new Promise((ok) => servidor.close(ok)) };
}
