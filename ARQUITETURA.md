# Sistema de Automação Web Agendada — Arquitetura

> Regra de ouro do projeto: **nada depende de IA**. Todo comportamento é determinístico:
> seletores CSS/texto/papel (role), estados de elemento, condições de URL e regras escritas na configuração.
> Se o seletor não bate, o sistema **para e avisa** — nunca "adivinha".

---

## 1. Análise dos requisitos (resumo)

| Bloco | O que precisa existir |
|---|---|
| Motor | Executar uma lista de etapas num navegador real (Playwright), com esperas por estado, nunca por tempo fixo |
| Agendador | Dias da semana, vários horários, início/fim, fuso, pausar, rodar manual, rodar "teste", sem duplicar |
| Configuração | Automações criadas sem mexer no código, guardadas no SQLite, validadas antes de salvar |
| Sessão | Login manual 1ª vez, perfil persistente, detectar deslogado → parar e avisar |
| Resiliência | Timeouts, tentativas com backoff, checar internet, reiniciar navegador, screenshots, limite de tentativas |
| Telegram | Notificações + comandos remotos, só para usuários autorizados |
| Painel web | Lista, próxima/última execução, histórico, taxa de sucesso, editor visual de etapas |
| Auditoria | Cada etapa registrada: página, elemento, ação, horário, resultado, screenshot |

---

## 2. Problemas técnicos que precisam ser resolvidos desde o início

1. **O perfil persistente do navegador só pode ser aberto por um processo por vez.**
   `launchPersistentContext` trava a pasta do perfil. Consequência boa: isso nos obriga a ter **uma fila única de execução** — o que também resolve "execuções simultâneas".
2. **A pasta do projeto está dentro do OneDrive.** O OneDrive sincronizando o banco SQLite e o perfil do Chrome enquanto estão abertos causa arquivos corrompidos/travados.
   → Dados vivos (banco, perfil, screenshots, logs) ficam em `%LOCALAPPDATA%\AutomacaoTarefa\`. O código pode continuar no OneDrive.
3. **Computador desligado ou dormindo no horário.** Nenhum agendador em Node roda com o PC dormindo.
   → Política de "execução perdida" (misfire): ao voltar, se ainda estiver dentro de uma janela de tolerância (ex.: 15 min) executa; senão registra como `perdida` e avisa no Telegram. Opcional: tarefa do Agendador do Windows com "acordar o computador".
4. **Duplicidade.** Dois riscos: (a) o agendador disparar duas vezes o mesmo horário; (b) uma tentativa repetir um clique que já surtiu efeito.
   → (a) chave única no banco `(automacao_id, horario_previsto)`; (b) etapas marcadas como `perigosa` só são repetidas depois de checar a condição "já concluído".
5. **Login exige navegador visível.** Rodar em segundo plano (headless) e logar manualmente não combinam. → Modo `visivel` por padrão; comando "abrir para login" abre o navegador com o mesmo perfil e espera você logar.
6. **Distinguir "internet caiu" de "site fora" de "seletor mudou".** Cada um tem tratamento diferente (esperar, tentar depois, parar e avisar). O motor classifica o erro antes de decidir.
7. **Telegram é a porta de entrada remota.** Precisa de lista de usuários autorizados, senão qualquer pessoa que achar o bot controla seu navegador.

---

## 3. Arquitetura proposta

```
                ┌───────────────┐      ┌────────────────┐
  Telegram  ───▶│  Bot (grammY) │      │ Painel web     │◀── navegador (local ou via Tailscale)
                └──────┬────────┘      │ (Fastify)      │
                       │               └───────┬────────┘
                       ▼                       ▼
                ┌─────────────────────────────────────┐
                │   Serviços (camada de aplicação)    │  ← única porta para regras: validar, salvar, enfileirar
                └──┬──────────────┬───────────────┬───┘
                   ▼              ▼               ▼
            ┌──────────┐   ┌────────────┐   ┌────────────┐
            │Agendador │──▶│ Fila única │──▶│   Motor    │──▶ Playwright (perfil persistente)
            └──────────┘   └────────────┘   │ de etapas  │
                   ▲                        └─────┬──────┘
                   │                              ▼
            ┌──────┴──────────────────────────────────────┐
            │ Banco SQLite (automações, execuções, etapas,│
            │ logs) + pasta de screenshots                │
            └─────────────────────────────────────────────┘
                                   │
                              Notificador ──▶ Telegram
```

Tudo roda em **um único processo Node.js**. É mais simples de manter, não precisa de servidor extra e a fila única garante que só uma automação usa o navegador por vez.

### Tecnologias (todas gratuitas/open source)

| Função | Escolha | Por quê |
|---|---|---|
| Navegador | **Playwright** (`launchPersistentContext`, canal `chrome` ou Chromium) | Auto-wait, locators, screenshots, perfil persistente |
| Banco | **better-sqlite3** | Síncrono, rápido, transações simples, sem servidor |
| Agendador | **Próprio**, usando **Luxon** para fuso horário | Cron libs não sabem "data início/fim", misfire nem evitar duplicata persistida; o nosso calcula a próxima execução e grava no banco |
| Validação | **Zod** | Valida configuração vinda do painel, do Telegram ou de arquivo |
| Telegram | **grammY** | Moderno, bom suporte a conversas e botões |
| Web | **Fastify** + HTML/JS simples (sem framework pesado) | Fácil de ler e manter |
| Logs | **pino** (arquivo) + tabela no banco | Logs técnicos + trilha de auditoria consultável |
| Testes | **node:test** (nativo) + páginas HTML locais de teste | Testar o motor sem depender de site real |
| Manter ligado | **Agendador de Tarefas do Windows** ("ao fazer logon") | Volta sozinho após reiniciar o PC; roda na sua sessão (necessário para navegador visível) |

---

## 4. Como cada componente funciona

### 4.1 Motor de execução (`src/motor`)
Recebe uma automação + uma execução e roda as etapas em ordem. Para **cada etapa**:

1. **Localizar** o elemento pelo seletor (CSS, `text=`, `role=`) e exigir que exista **exatamente 1** (`strict`). Zero ou vários → erro "elemento não identificado com segurança".
2. **Verificar estado**: visível, habilitado, estável (Playwright faz isso no `click`, mas registramos explicitamente).
3. **Agir como usuário**: `hover()` (move o cursor até o botão) → `click()`. Preencher usa `fill`/`pressSequentially`; selecionar usa `selectOption`. Nada de `page.evaluate` para simular resultado, nada de chamar API do site.
4. **Confirmar o resultado** da etapa: cada etapa pode ter `espera_depois` (ex.: elemento X aparece, URL muda, texto aparece). Clique sem confirmação não conta como sucesso quando a confirmação foi configurada.
5. **Registrar**: URL, seletor, ação, horário início/fim, resultado, screenshot (sempre em erro; opcional em sucesso).

Ações suportadas: `abrir_url`, `aguardar_carregamento`, `clicar`, `preencher`, `selecionar`, `aguardar_elemento`, `aguardar_sumir`, `verificar_texto`, `screenshot`, `atualizar`, `voltar`, `avancar`, `fechar_pagina`, `verificar_login`.

### 4.2 Tratamento de erros (`src/erros`)
Todo erro vira uma de poucas categorias, e cada categoria tem uma regra fixa:

| Categoria | Exemplo | O que o sistema faz |
|---|---|---|
| `SEM_INTERNET` | DNS falha, `net::ERR_INTERNET_DISCONNECTED` | Espera a conexão voltar (checa a cada X s, com limite), depois **reavalia em que etapa está** antes de seguir |
| `SITE_FORA` | HTTP 5xx, timeout de navegação | Tenta de novo com backoff (ex.: 5s, 15s, 45s) até o limite |
| `LENTO` | Elemento demora | Só espera mais (até o timeout da etapa). **Não** clica de novo |
| `ELEMENTO_NAO_ENCONTRADO` | Seletor mudou | Screenshot + **para** + avisa. Sem insistir |
| `SESSAO_EXPIRADA` | Caiu na tela de login | **Para** + avisa + automação fica em `aguardando_login` |
| `NAVEGADOR_QUEBROU` | Crash, contexto fechado | Fecha tudo, reabre o perfil, reinicia a execução (1 vez) |
| `VERIFICACAO_FALHOU` | Texto de sucesso não apareceu | Falha da execução, screenshot, avisa |

Limites sempre finitos: `tentativas_max` por automação, tempo máximo total da execução, e um "disjuntor": 3 execuções seguidas com falha → a automação se pausa sozinha e avisa.

**Etapas perigosas (anti-duplicidade):** uma etapa pode ter
```yaml
perigosa: true
ja_concluido_se: { texto: "Operação realizada" }
```
Antes de repetir (ou ao retomar depois de queda de internet) o motor checa `ja_concluido_se`. Se for verdadeiro, pula a etapa em vez de clicar de novo.

### 4.3 Sessão / autenticação (`src/navegador`)
- Perfil persistente em `%LOCALAPPDATA%\AutomacaoTarefa\perfil\`.
- Cada automação define como saber se está logado, de forma determinística:
  ```yaml
  login:
    logado_se: { elemento: "#menu-usuario" }
    deslogado_se: { url_contem: "/login" }
  ```
- Comando `/login` (ou botão no painel): abre o navegador visível nessa URL e espera até `logado_se` ficar verdadeiro (com limite de tempo). Depois libera as automações que estavam em `aguardando_login`.
- **Nenhuma senha é guardada.** O login é feito por você; o que fica salvo são os cookies do próprio perfil do navegador, protegidos pela sua conta do Windows. O token do bot fica num `.env` fora do Git.

### 4.4 Agendador (`src/agendador`)
- Cada automação tem `agenda`: `dias` (seg..dom), `horarios` (["08:00","14:30"]), `inicio`, `fim`, `fuso` (ex.: `America/Sao_Paulo`).
- A cada 30 s: busca automações ativas cujo `proxima_execucao <= agora`, cria a execução com chave única `(automacao_id, horario_previsto)` — se já existe, o banco recusa (sem duplicata, mesmo após reiniciar) — e manda para a fila.
- Recalcula `proxima_execucao` com Luxon (trata horário de verão/fuso corretamente).
- Estados da automação: `ativa`, `pausada`, `desativada`, `aguardando_login`.
- "Executar agora" e "Executar teste" entram na mesma fila. O modo teste marca a execução como `teste` (não conta na taxa de sucesso e pode pular etapas perigosas, se você quiser).

### 4.5 Fila (`src/fila`)
Uma fila em memória com persistência no banco (status `na_fila`). Ao iniciar, execuções que estavam `rodando` quando o PC desligou viram `interrompida` (e você é avisado) — **não são reexecutadas automaticamente**, por segurança contra duplicidade.

### 4.6 Notificações (`src/notificacoes`)
Interface única `notificar(evento, dados)`; o Telegram é só uma implementação. Mensagens no formato que você descreveu (✅ / ❌ / ⚠️ sessão expirada / 📡 sem conexão). Se o Telegram falhar, a mensagem fica guardada e é reenviada depois.

### 4.7 Telegram — controle remoto (`src/telegram`)
- **Controle de acesso:** `TELEGRAM_USUARIOS_PERMITIDOS` (lista de IDs numéricos). Qualquer outro ID recebe silêncio e é registrado no log.
- Papéis simples: `admin` (tudo) e `leitor` (só `/status`, `/listar`, `/historico`).
- Comandos: `/status`, `/listar`, `/executar`, `/testar`, `/pausar`, `/ativar`, `/historico`, `/login`, `/ajuda`.
- Ações que mudam algo usam **botões inline** para escolher a automação e **pedem confirmação** ("Executar *Minha tarefa*? ✅ Sim / ❌ Não").

### 4.8 Painel web (`src/web`)
Vale a pena: o editor de etapas por formulário é muito mais confortável que Telegram.
- Tela inicial: cartões com status, próxima/última execução, taxa de sucesso, botões Executar / Testar / Pausar / Editar.
- Editor: lista de etapas onde cada linha é "Ação ▾ | Seletor | Valor | Timeout | Perigosa? | Confirmar com…", com subir/descer/remover.
- Botão **"Testar seletor"**: abre a página com o perfil e diz se o seletor encontra 0, 1 ou vários elementos (sem IA — é só contagem). Isso ajuda muito a montar automações.
- Histórico com cada etapa e screenshot.
- Proteção: escuta só em `127.0.0.1` + senha do painel (hash com `scrypt`, nativo do Node). Para acessar de longe: **Tailscale** (gratuito, sem abrir porta no roteador).

---

## 5. Configuração remota

Três caminhos, todos passam pela **mesma validação Zod** antes de salvar:

1. **Telegram, edição rápida** (conversa guiada com botões):
   `/editar` → escolhe automação → escolhe campo (Horários / Dias / URL / Ativar-Desativar) → digita valor → bot mostra o "antes e depois" → confirma.
2. **Telegram, etapas completas:** `/exportar` devolve o arquivo `.yaml` da automação; você edita no celular e envia o arquivo de volta. O bot valida, mostra os erros (ex.: "etapa 3: seletor vazio") ou a diferença, e pede confirmação.
3. **Painel web** pelo Tailscale, com o editor visual.

Toda alteração gera uma **versão** (tabela `automacao_versoes`), então dá para desfazer.

Exemplo de automação em YAML:
```yaml
nome: Minha tarefa diária
url: https://exemplo.com
agenda:
  dias: [seg, ter, qua, qui, sex]
  horarios: ["08:00"]
  fuso: America/Sao_Paulo
login:
  deslogado_se: { url_contem: "/login" }
limites:
  timeout_etapa_ms: 30000
  tentativas: 3
etapas:
  - acao: abrir_url
  - acao: aguardar_elemento
    seletor: "#botao-inicial"
  - acao: clicar
    seletor: "#botao-inicial"
    confirmar_com: { elemento: "#confirmar" }
  - acao: clicar
    seletor: "#confirmar"
    perigosa: true
    ja_concluido_se: { texto: "Operação realizada" }
  - acao: verificar_texto
    texto: "Operação realizada"
sucesso_se: { texto: "Operação realizada" }
```

---

## 6. Estrutura de pastas

```
AutomaçãoTarefa/
├─ package.json
├─ .env.example              # TELEGRAM_TOKEN, usuários permitidos, senha do painel (hash)
├─ ARQUITETURA.md
├─ exemplos/                 # automações .yaml de exemplo
├─ src/
│  ├─ index.js               # liga tudo: banco → agendador → fila → bot → web
│  ├─ config/                # caminhos (%LOCALAPPDATA%), leitura do .env
│  ├─ banco/                 # conexão, migrações, repositórios (automacoes, execucoes, etapas)
│  ├─ automacoes/            # esquema Zod, validar, importar/exportar YAML, versões
│  ├─ agendador/             # calcular próxima execução, loop, misfire
│  ├─ fila/                  # fila única + trava
│  ├─ navegador/             # abrir/fechar perfil persistente, checar login, reiniciar
│  ├─ motor/
│  │  ├─ executor.js         # roda a lista de etapas
│  │  └─ acoes/              # um arquivo por ação (clicar.js, preencher.js…)
│  ├─ erros/                 # classificar erro, backoff, checar internet
│  ├─ notificacoes/          # interface + telegram + fila de reenvio
│  ├─ telegram/              # comandos, autenticação, conversas de edição
│  ├─ web/                   # servidor Fastify + public/ (HTML/CSS/JS)
│  └─ log/                   # pino + auditoria
├─ tests/
│  ├─ paginas/               # sites falsos locais (botão lento, botão que some, tela de login…)
│  └─ *.test.js
└─ scripts/
   └─ instalar-tarefa-windows.ps1   # registra no Agendador de Tarefas
```

Dados vivos (fora do OneDrive): `%LOCALAPPDATA%\AutomacaoTarefa\{banco.sqlite, perfil\, screenshots\, logs\}`.

---

## 7. Riscos e limitações

- **PC precisa estar ligado e com seu usuário logado no Windows** (o navegador abre na sua sessão).
- **Mudança no layout do site quebra seletores.** O sistema detecta e para, mas quem conserta o seletor é você (o "Testar seletor" ajuda). Preferir seletores estáveis: `id`, `data-*`, `role` + nome, texto exato.
- **Sessões expiram** conforme a regra de cada site; o sistema só consegue avisar e esperar você logar.
- **Captchas / verificação em duas etapas** aparecem como "não logado" ou "elemento não encontrado" → para e avisa; você resolve manualmente.
- **Fila única** = uma automação por vez. Se duas caírem no mesmo minuto, a segunda espera.
- **Execuções interrompidas por queda de energia não são retomadas sozinhas** (decisão proposital contra duplicidade).
- **Token do Telegram vazado** = risco de controle. Mitigado pela lista de IDs permitidos, mas guarde o `.env` com cuidado.

---

## 8. Plano de desenvolvimento por etapas

Cada fase termina com testes automáticos (`npm test`) e um teste manual que você faz antes de avançar.

| Fase | Entrega | Como testar |
|---|---|---|
| **1. Base** | `package.json`, config de caminhos, banco SQLite + migrações, esquema Zod da automação, importar YAML | Testes: YAML válido salva; inválido mostra erro claro |
| **2. Motor** | Navegador persistente + ações + registro de etapas + screenshots | Páginas locais de teste: botão lento, botão desabilitado, elemento que nunca aparece, seletor ambíguo |
| **3. Erros e resiliência** | Classificação, backoff, checagem de internet, reinício do navegador, etapas perigosas | Simular: servidor de teste fora, internet desligada (desligar Wi-Fi), crash do navegador |
| **4. Sessão** | `verificar_login`, modo "abrir para login", estado `aguardando_login` | Página de teste com login falso + cookie |
| **5. Agendador + fila** | Próxima execução, misfire, chave anti-duplicata, executar agora/teste | Testes com relógio simulado; reiniciar o processo no meio |
| **6. Notificações Telegram** | Mensagens de início/fim/erro/sessão/conexão | Você cria o bot no @BotFather e recebe as mensagens |
| **7. Controle remoto Telegram** | Comandos, permissões, confirmação, editar/exportar/importar | Testar pelo celular, inclusive com conta não autorizada |
| **8. Painel web** | Dashboard, histórico, editor visual, testar seletor | Uso real no navegador |
| **9. Operação diária** | Script do Agendador do Windows, rotação de logs, disjuntor | Reiniciar o PC e ver o sistema voltar sozinho |
