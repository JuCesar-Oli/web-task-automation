# web-task-automation

Sistema de **automação web agendada e determinística** com Playwright. Você descreve uma tarefa como uma lista de etapas (em YAML ou no editor visual) e escolhe os dias e horários. O sistema executa a tarefa num navegador real, registra cada etapa com screenshot e avisa você pelo Telegram.

> **Regra de ouro: nada depende de IA.** Toda ação usa seletores CSS, de texto ou de papel (role), estados de elemento e condições de URL escritas na configuração. Se um seletor não bate, o sistema **para e avisa**. Ele nunca tenta adivinhar.

## Funcionalidades

- **Motor de etapas**: `abrir_url`, `clicar`, `clicar_duas_vezes`, `preencher`, `selecionar`, `aguardar_elemento`, `aguardar_sumir`, `aguardar_carregamento`, `verificar_texto`, `verificar_login`, `fechar_pagina`. O motor espera o estado do elemento, nunca um tempo fixo.
- **Agendador próprio**: dias da semana, vários horários por dia, data de início e de fim, fuso horário, pausar, rodar agora e rodar em modo teste. Trata **execuções perdidas** (quando o PC estava dormindo) e impede execução duplicada com uma chave única no banco.
- **Novas tentativas seguras**: etapas marcadas como `perigosa` só são repetidas depois de conferir a condição "já foi feito?". Assim um clique que já funcionou nunca é repetido.
- **Resiliência**: timeout por etapa, novas tentativas com intervalo crescente (backoff), checagem de internet e reinício do navegador. O erro é classificado como internet caiu, site fora, seletor mudou ou sessão deslogada.
- **Sessão persistente**: você faz o login manual uma vez e o perfil do navegador lembra. Se a sessão cair, a execução para e você recebe um aviso.
- **Bot do Telegram**: notificações e comandos remotos (`/status`, `/listar`, `/historico`, `/parar`), só para os IDs autorizados.
- **Painel web**: lista de automações, próxima e última execução, histórico, taxa de sucesso e editor visual de etapas. A senha é guardada só como hash, e as tentativas de login têm limite.
- **Auditoria**: cada etapa registra a página, o elemento, a ação, o horário, o resultado e o screenshot. Logs e screenshots antigos são apagados automaticamente.

## Arquitetura

```
Bot do Telegram ─┐                 ┌─ Painel web (Fastify)
                 ▼                 ▼
        Camada de serviços (validar · salvar · enfileirar)
                 │
 Agendador ─▶ Fila única ─▶ Motor de etapas ─▶ Playwright (perfil persistente)
                 │
        SQLite (automações, execuções, etapas, logs) + screenshots
                 │
        Notificador ─▶ Telegram
```

Tudo roda em **um único processo Node.js**. O perfil persistente do navegador só pode ser aberto por um processo de cada vez, então uma **fila única de execução** é obrigatória. Ela também garante que duas automações nunca rodem ao mesmo tempo. O desenho completo está em [ARQUITETURA.md](ARQUITETURA.md).

## Tecnologias e por que foram escolhidas

| Necessidade | Escolha | Por quê |
|---|---|---|
| Navegador | **Playwright** | Espera automática (auto-wait), locators, screenshots e perfil persistente |
| Banco | **better-sqlite3** | Síncrono, rápido, com transações simples e sem servidor |
| Agendamento | **Próprio + Luxon** | Bibliotecas de cron não tratam data de início e fim, execução perdida nem duplicidade gravada no banco |
| Validação | **Zod** | O mesmo esquema valida o que vem do painel, do Telegram e dos arquivos YAML |
| Telegram | **grammY** | Moderno, com bom suporte a conversas e botões |
| Web | **Fastify** + HTML/JS simples | Leve, fácil de ler e sem framework de front-end |
| Configuração | **yaml** | Automações podem ser escritas à mão e versionadas |
| Testes | **node:test** + site falso local | Testa o motor sem depender de nenhum site real |
| Sempre ligado | **Agendador de Tarefas do Windows** (ao fazer logon) | Volta sozinho depois de reiniciar o PC e roda na sessão do usuário, que o navegador visível exige |

## Como rodar

Requisitos: **Node.js 22+** no Windows. Em algumas máquinas, o `better-sqlite3` precisa das Visual Studio Build Tools (C++).

```bash
npm install
npx playwright install chromium
cp .env.example .env          # token e IDs do Telegram (opcional)
npm run cli -- definir-senha  # senha do painel web
npm start                     # painel em http://127.0.0.1:3210
```

Para testar sem nenhum site real, use a demonstração local:

```bash
npm run site-demo             # site falso em http://127.0.0.1:4321
# em outro terminal, importe exemplos/demo-local.yaml no painel e rode
```

Exemplo de automação (`exemplos/minha-tarefa.yaml`):

```yaml
nome: Minha tarefa diária
url: https://exemplo.com
agenda: { dias: [seg, ter, qua, qui, sex], horarios: ["08:00"], fuso: America/Sao_Paulo }
etapas:
  - acao: abrir_url
  - acao: clicar
    seletor: "#confirmar"
    perigosa: true
    ja_concluido_se: { texto: "Operação realizada" }
sucesso_se: { texto: "Operação realizada" }
```

## Testes

```bash
npm test
```

São 128 testes divididos em 9 fases: configuração, motor, resiliência, sessão, agendador, notificações, Telegram, painel web e operação. Eles rodam contra um site falso local (`tests/site-demo.js`), sem tocar em nenhum site real.

## Limitações e próximos passos

**Limitações conhecidas**
- Funciona só no **Windows**: os scripts de início automático usam o Agendador de Tarefas.
- O **PC precisa estar ligado e com a sessão aberta** no horário. Se ele estiver dormindo, a execução é registrada como perdida e você recebe um aviso.
- O **login manual** é feito com o navegador visível, e só na primeira vez ou quando a sessão expira.
- Roda **uma automação por vez** (fila única). Isso foi decidido de propósito, por causa do perfil persistente do navegador.
- Se o site mudar o layout, o seletor deixa de bater e a automação **para e avisa**. Alguém precisa ajustar a etapa.

**Próximos passos**
- Rodar os testes automaticamente no GitHub Actions (CI).
- Adicionar um GIF curto do painel e do gravador de etapas.
- Deixar os testes que dependem de tempo menos sensíveis à velocidade da máquina.
- Oferecer suporte a Linux e macOS.

## Licença

[MIT](LICENSE).

## Autoria

Desenvolvido por **Juliano (JuCesar-Oli)**.

---

## 🇺🇸 In English

**Scheduled, deterministic web automation** built with Node.js and Playwright. You describe a task as a list of steps (YAML or a visual editor), and a custom scheduler runs it in a real browser on the days and times you choose. It handles missed runs, duplicate prevention and safe retries. Every step is logged with a screenshot, and you get reports and remote commands through a Telegram bot and a password-protected web panel. There is no AI involved: if a selector does not match, it stops and warns you. **Stack:** Playwright, SQLite (better-sqlite3), Luxon, Zod, grammY and Fastify. **Tests:** 128 tests with `node:test` against a local fake site. MIT licensed.
