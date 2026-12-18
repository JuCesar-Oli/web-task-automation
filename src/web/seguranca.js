// Senha do painel e sessões de login.
// A senha NUNCA é guardada: guardamos só um "hash" scrypt (impossível de reverter)
// com um sal aleatório. Formato no .env: PAINEL_SENHA_HASH=scrypt:<sal>:<hash>
import crypto from 'node:crypto';

export function gerarHashSenha(senha) {
  if (!senha || senha.length < 8) throw new Error('A senha precisa ter pelo menos 8 caracteres');
  const sal = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(senha, sal, 64).toString('hex');
  return `scrypt:${sal}:${hash}`;
}

export function conferirSenha(senha, guardado) {
  const [tipo, sal, hash] = String(guardado ?? '').split(':');
  if (tipo !== 'scrypt' || !sal || !hash) return false;
  const calculado = crypto.scryptSync(String(senha ?? ''), sal, 64);
  const esperado = Buffer.from(hash, 'hex');
  // Comparação em tempo constante: não dá pistas pelo tempo de resposta.
  return esperado.length === calculado.length && crypto.timingSafeEqual(esperado, calculado);
}

// Sessões em memória (reiniciar o sistema = entrar de novo). Duram 12 h.
export function criarSessoes({ duracaoMs = 12 * 60 * 60_000 } = {}) {
  const sessoes = new Map();
  const tentativas = []; // horários de senhas erradas (para frear tentativas em massa)
  return {
    criar() {
      const token = crypto.randomBytes(32).toString('hex');
      sessoes.set(token, Date.now() + duracaoMs);
      return token;
    },
    valida(token) {
      const expira = token && sessoes.get(token);
      if (!expira) return false;
      if (expira < Date.now()) { sessoes.delete(token); return false; }
      return true;
    },
    encerrar: (token) => sessoes.delete(token),
    // Mais de 5 erros em 10 min → bloqueia novas tentativas por um tempo.
    bloqueado() {
      const limite = Date.now() - 10 * 60_000;
      while (tentativas.length && tentativas[0] < limite) tentativas.shift();
      return tentativas.length >= 5;
    },
    registrarErro: () => tentativas.push(Date.now()),
  };
}

export function lerCookie(cabecalho, nome) {
  for (const parte of String(cabecalho ?? '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return decodeURIComponent(v.join('='));
  }
  return null;
}
