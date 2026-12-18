// Checagem de conexão SEM abrir o navegador: tenta abrir uma conexão TCP
// com o servidor do site (o mesmo que o navegador faria). Se o nome não resolve
// ou ninguém atende, consideramos "sem conexão".
import net from 'node:net';
import { dormir } from './politica.js';

export function siteAlcancavel(url, timeoutMs = 5000) {
  const u = new URL(url);
  const porta = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  return new Promise((resolver) => {
    const s = net.connect({ host: u.hostname, port: porta });
    const fim = (ok) => { s.destroy(); resolver(ok); };
    s.setTimeout(timeoutMs, () => fim(false));
    s.once('connect', () => fim(true));
    s.once('error', () => fim(false));
  });
}

// Fica checando até o site responder ou o tempo máximo acabar.
// Devolve true (voltou) ou false (desistiu).
export async function esperarConexao(url, { intervaloMs = 10_000, maximoMs = 10 * 60_000, sinal,
  verificar = siteAlcancavel, aoEsperar = () => {} } = {}) {
  const limite = Date.now() + maximoMs;
  for (;;) {
    if (await verificar(url)) return true;
    if (Date.now() + intervaloMs > limite) return false;
    aoEsperar();
    await dormir(intervaloMs, sinal);
  }
}
