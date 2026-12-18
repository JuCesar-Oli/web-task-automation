// Trava do perfil: garante que só UM processo usa o perfil do navegador por vez
// (ex.: o serviço agendado e um "executar" pela linha de comando ao mesmo tempo).
// É um arquivo "perfil.lock" com o número do processo (PID) dono da trava.
// Se o dono morreu sem liberar (queda de energia), a trava é considerada velha e removida.
import fs from 'node:fs';
import { ErroAutomacao } from '../erros/erros.js';
import { dormir } from '../erros/politica.js';

export const PERFIL_EM_USO = 'PERFIL_EM_USO';

function processoVivo(pid) {
  try {
    process.kill(pid, 0); // sinal 0 = só pergunta se o processo existe
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // existe, mas é de outro usuário
  }
}

function tentarPegar(arquivo) {
  try {
    const fd = fs.openSync(arquivo, 'wx'); // 'wx' falha se o arquivo já existe (operação atômica)
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, desde: new Date().toISOString() }));
    fs.closeSync(fd);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let dono = null;
    try { dono = JSON.parse(fs.readFileSync(arquivo, 'utf8')); } catch { /* arquivo pela metade */ }
    if (!dono?.pid || !processoVivo(dono.pid)) {
      fs.rmSync(arquivo, { force: true }); // trava velha: o dono não existe mais
      return tentarPegar(arquivo);
    }
    return false;
  }
}

// Pega a trava, esperando até "esperarMs" se outro processo estiver usando.
// Devolve uma função liberar(). Dentro do MESMO processo a fila (fase 5) evita disputa.
export async function pegarTravaPerfil(perfil, { esperarMs = 60_000, intervaloMs = 1000 } = {}) {
  const arquivo = `${perfil}.lock`;
  const limite = Date.now() + esperarMs;
  while (!tentarPegar(arquivo)) {
    if (Date.now() >= limite) {
      throw new ErroAutomacao(PERFIL_EM_USO, 'O perfil do navegador está em uso por outra execução');
    }
    await dormir(intervaloMs);
  }
  let liberada = false;
  return () => {
    if (liberada) return;
    liberada = true;
    try {
      const dono = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      if (dono.pid === process.pid) fs.rmSync(arquivo, { force: true });
    } catch { /* já não existe */ }
  };
}
