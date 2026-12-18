// Log do sistema: escreve na tela E num arquivo por dia (logs/2026-12-10.log).
// Como o nome do arquivo é a data, a "rotação" acontece sozinha à meia-noite.
// Arquivos mais velhos que "dias" são apagados (na partida e uma vez por dia).
import fs from 'node:fs';
import path from 'node:path';

const doisDigitos = (n) => String(n).padStart(2, '0');
export const nomeDoDia = (d = new Date()) => `${d.getFullYear()}-${doisDigitos(d.getMonth() + 1)}-${doisDigitos(d.getDate())}`;

// Apaga arquivos de uma pasta (e subpastas) mais velhos que "dias". Devolve quantos apagou.
export function limparAntigos(pasta, dias, { agora = Date.now(), extensoes = null } = {}) {
  if (!fs.existsSync(pasta) || !(dias > 0)) return 0;
  const limite = agora - dias * 24 * 60 * 60 * 1000;
  let apagados = 0;
  for (const item of fs.readdirSync(pasta, { withFileTypes: true })) {
    const caminho = path.join(pasta, item.name);
    try {
      if (item.isDirectory()) {
        apagados += limparAntigos(caminho, dias, { agora, extensoes });
        if (!fs.readdirSync(caminho).length) fs.rmdirSync(caminho); // pasta ficou vazia
      } else if (!extensoes || extensoes.includes(path.extname(item.name).toLowerCase())) {
        if (fs.statSync(caminho).mtimeMs < limite) { fs.rmSync(caminho); apagados++; }
      }
    } catch { /* arquivo em uso: fica para a próxima limpeza */ }
  }
  return apagados;
}

export function criarLog({ pasta, dias = 30, tela = true, agora = () => new Date() } = {}) {
  fs.mkdirSync(pasta, { recursive: true });
  let diaAtual = null;

  function escrever(nivel, msg) {
    const d = agora();
    const linha = `[${d.toLocaleTimeString('pt-BR')}]${nivel === 'erro' ? ' ERRO' : ''} ${msg}`;
    if (tela) (nivel === 'erro' ? console.error : console.log)(linha);
    const dia = nomeDoDia(d);
    if (dia !== diaAtual) { // virou o dia: aproveita para limpar os velhos
      diaAtual = dia;
      limparAntigos(pasta, dias, { agora: d.getTime(), extensoes: ['.log', '.txt'] });
    }
    try {
      fs.appendFileSync(path.join(pasta, `${dia}.log`), `${linha}\n`);
    } catch { /* disco cheio etc.: não derruba o sistema por causa do log */ }
  }

  const log = (msg) => escrever('info', msg);
  log.erro = (msg) => escrever('erro', msg);
  log.arquivoDeHoje = () => path.join(pasta, `${nomeDoDia(agora())}.log`);
  return log;
}
