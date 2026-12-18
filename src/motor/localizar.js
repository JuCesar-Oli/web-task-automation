// Transforma o seletor salvo num "localizador" do Playwright.
//
// Caso especial: `tag:text-is("Texto")`, que é o que o gravador gera para botões e links.
// No Playwright puro, :text-is só aceita o texto que está DIRETAMENTE dentro do elemento.
// Em muitos sites o texto fica num <span> dentro do botão:
//   <button><span>Entrar</span></button>
// e aí `button:text-is("Entrar")` não acha nada, mesmo com o botão na tela.
// Aqui ele quer dizer: "a tag cujo texto completo (com o que tem dentro) é exatamente esse",
// do mesmo jeito que o gravador conta quando sugere o seletor.
const TEXTO_EXATO = /^(.*):text-is\((["'])((?:\\.|(?!\2).)*)\2\)$/s;

const escaparRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function localizar(pagina, seletor) {
  const m = TEXTO_EXATO.exec(seletor.trim());
  if (!m || !m[1] || m[1].includes(':text')) return pagina.locator(seletor);
  const texto = m[3].replace(/\\(.)/g, '$1').trim().replace(/\s+/g, ' ');
  const exato = new RegExp(`^\\s*${escaparRegex(texto).replace(/ /g, '\\s+')}\\s*$`);
  return pagina.locator(m[1]).filter({ hasText: exato });
}
