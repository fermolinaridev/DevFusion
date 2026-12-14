# Google Antigravity como terceiro agente

O Google Antigravity entra ao lado do Claude Code e do Codex pela **CLI oficial `agy`**, sem modificações. O login é pela própria CLI, com a conta Google (planos Free, Pro e Ultra). Não há chaves de API, nem API paga como alternativa, nem dependência da IDE do Antigravity, de WSL, Docker ou VM.

## Fontes oficiais consultadas (2026-12-14)
- Instalação: https://antigravity.google/docs/install/?tab=cli
- Referência da CLI: https://antigravity.google/docs/cli/reference/
- Modo headless: https://antigravity.google/docs/cli/headless/
- Uso e cota: https://antigravity.google/docs/cli/commands/usage/
- Solução de problemas: https://antigravity.google/docs/cli/troubleshooting/
- Termos: https://antigravity.google/terms/

Conferido na CLI real 1.5.30, instalada com autorização no Windows 11 x64 em 2026-12-14:
- `agy --help` lista `--mode` (accept-edits, auto, plan).
- `agy login --help` documenta `--status` ("0 if signed in, 1 otherwise") e `--no-browser`.
- Sem login, `agy login --status` respondeu `Error: not signed in` com código 1.
- O instalador PowerShell confere o SHA-512 do binário, grava em `%LOCALAPPDATA%\agy\bin` e adiciona essa pasta ao PATH do usuário.

## Comandos usados pelo DevFusion
| Uso | Comando | Observação |
|---|---|---|
| Versão (System Doctor) | `agy --version` | Só leitura. |
| Conta (System Doctor) | `agy login --status` | Código 0 = conectado, 1 = não conectado. Qualquer outro código vira "desconhecido", nunca login. |
| Login | `agy login` | Roda no terminal integrado e abre o navegador. |
| Sessão | `agy` | TUI interativa no diretório atual (raiz do workspace ou worktree). |
| Somente leitura | `agy --mode plan` | Modo de planejamento listado na referência. |

O DevFusion **nunca** usa `--dangerously-skip-permissions`, `--mode auto`, `-p/--print` (headless) nem `agy acp`.

## Instalação
O app mostra o comando oficial e a página de origem, mas **não executa** scripts baixados da internet: você roda no seu terminal.

- **Windows 10/11 (PowerShell):** `irm https://antigravity.google/cli/install.ps1 | iex`
- **Windows (Prompt de Comando):** `curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd`
- **macOS (Apple Silicon e Intel) e Linux:** `curl -fsSL https://antigravity.google/cli/install.sh | bash`

Onde a CLI fica:
- Windows: `%LOCALAPPDATA%\agy\bin`.
- macOS e Linux: `~/.local/bin/agy`.

O DevFusion procura nesses locais mesmo que o PATH não os inclua. Isso cobre dois casos: o instalador só altera o PATH de terminais novos, e no macOS um app aberto pelo Finder não herda o PATH do zsh. Também dá para escolher o executável em **Configurações → Caminhos das CLIs**, com espaços e acentos aceitos. Depois de instalar, clique em **Revalidar**.

## Autenticação e assinatura
- O login e as credenciais ficam com a CLI, no chaveiro do sistema (Acesso às Chaves no macOS, Gerenciador de Credenciais no Windows).
- O DevFusion não lê tokens, cookies nem chaveiros e não intercepta o login.
- `agy login --status` não informa *como* a conta está conectada. Se você configurou `GEMINI_API_KEY` (com `modelProvider: "gemini"`) ou ADC (`AGY_ADC_AUTH`) na sua própria configuração, o uso pode ser cobrado fora do plano.
- O DevFusion não repassa essas variáveis: o ambiente das CLIs é uma lista fixa sem chaves.

### O que os termos permitem (seção 6 dos termos adicionais)
- **Permitido:** rodar a CLI sem modificação por interfaces suportadas. Isso inclui uma interface de terceiros (ACP), o modo headless e chamar a CLI como ferramenta ou subagente.
- **Proibido:**
  - usar tokens ou credenciais do Antigravity fora do runtime oficial;
  - transformar a CLI em proxy de modelo;
  - compartilhar a assinatura entre pessoas.

O DevFusion só abre a CLI oficial num terminal, o que fica dentro do permitido.

## Interface
- **Lado a lado:** os botões **Agentes: Claude · Codex · Antigravity** escolhem de 1 a 3 colunas. O padrão continua Claude Code e Codex. Um agente com sessão aberta não pode ser escondido.
- **Chat:** destino **Google Antigravity** ou **Todos os abertos**. Debate e Debug colam em todos os agentes abertos. O envio continua sendo o seu Enter.
- **Encaminhar:** cada painel tem um seletor do agente de destino.
- **Tarefas:** desenvolvedor e revisor podem ser qualquer par de agentes diferentes.
- **Worktrees:** podem ser criados para o Antigravity, e ele pode iniciar dentro de um worktree para não disputar arquivos.
- **Atalho:** ⌘/Ctrl+Shift+3 foca o terminal do Antigravity.
- **Celular** (acesso pela rede de casa): mostra o estado do Antigravity.

## Uso dos planos
- `agy usage --json` existe (v1.5.22+), mas a documentação **não define os campos**.
- Para não inventar números, horários ou janelas, o card do Antigravity aparece como "indisponível".
- O botão **Ver cota no terminal (/usage)** digita `/usage` no terminal do Antigravity; quem envia é você.
- Pela documentação, o painel oficial mostra a cota por grupo de modelos, com janela semanal e de 5 horas.
- **Limite semanal:** não vale para o Antigravity. Ele nunca é parado nem bloqueado por esse limite, e a barra avisa isso.

## Orquestração
- O Antigravity **não** pode ser orquestrador nem worker do Dev Orchestrator.
- O papel depende de instruções, roster e scripts validados só com Claude Code e Codex.
- O ACP e o modo headless, embora permitidos pelos termos, não foram avaliados.
- No modo Dev Orchestrator, a interface avisa que o Antigravity fica fora.

## ai-memory
O ai-memory não tem harness para o Antigravity. Com a integração ligada, o Antigravity inicia direto, sem `ai-memory run`.

## Banco de dados
- **Migração 6 (`antigravity_agent`):** recria `agents` e `worktrees` para aceitar `antigravity` nos CHECKs.
- **Procedimento:** o documentado pelo SQLite — `foreign_keys` desligado fora da transação, cópia, `foreign_key_check` antes do COMMIT, religar.
- **Registros:** nenhum é apagado. `tasks.worktree_id` é preservado, porque o `ON DELETE SET NULL` não dispara.
- **Configurações antigas:** sem `cliPaths.antigravity`, continuam válidas.

## Solução de problemas
| Sintoma | O que fazer |
|---|---|
| "não instalado" logo após instalar | Clique em **Revalidar**. Se a CLI estiver em outro lugar, configure o caminho em Configurações. |
| `agy: command not found` no seu terminal | macOS: `export PATH="$HOME/.local/bin:$PATH"` no `~/.zshrc`. Windows: abra um terminal novo (o instalador muda o PATH do usuário). O DevFusion não precisa disso. |
| `secret keyring is locked` | macOS: abra Acesso às Chaves, procure "Antigravity CLI" e confira o acesso do `agy`. Linux: desbloqueie o GNOME Keyring ou o KWallet. |
| Login sem navegador | No seu terminal: `agy login --no-browser`. |
| `update.lock` (atualizador) | Apague `~/.gemini/antigravity-cli/updater/update.lock` ou use `AGY_CLI_DISABLE_AUTO_UPDATE=true`. |
| Conta "não verificada" | `agy login --status` respondeu com código diferente de 0/1, ou expirou. Clique em Revalidar. |

## Testes
- **Unitários (`tests/unit/antigravity.test.ts`):**
  - configuração e flags;
  - conta por código de saída;
  - detecção no Windows (`%LOCALAPPDATA%\agy\bin`, caminho com espaços) e no macOS/Linux (`~/.local/bin`, PATH mínimo);
  - caminho configurado e inválido;
  - Doctor com CLI falsa;
  - três agentes em PTYs independentes, `--mode plan`, colagem sem Enter, Ctrl+C, login, falha de processo e worktree;
  - recusa do papel de orquestrador;
  - chat "todos os abertos";
  - tarefas;
  - migração de um banco v5 com dados;
  - configurações antigas;
  - limite semanal;
  - uso indisponível.
- **E2E (`tests/e2e/antigravity.spec.ts`):**
  - agentes visíveis (1, 2, 3) e persistência;
  - Dev Orchestrator só com Claude/Codex;
  - card de uso;
  - caminho configurado;
  - com CLI falsa: Doctor, três sessões, chat para todos, encaminhamento e login.
- Testes com CLI falsa rodam no CI de macOS e Linux; no Windows são pulados, como os demais do projeto.
- O CI cobre Windows, Linux, macOS Apple Silicon e macOS Intel.

## Limitações
- CLI real testada só no Windows (`npm run test:real`, com PATH mínimo). Passaram a detecção no local oficial, a versão, o status da conta e a abertura e o encerramento num PTY junto com o Claude Code e o Codex.
- Ainda não testados com a CLI real: sessão com conta conectada, macOS e Linux. Os testes de sessão, login e três agentes usam uma CLI falsa.
- Sem leitura automática da cota (campos de `agy usage --json` não documentados) e sem limite semanal para o Antigravity.
- Sem automação: nada de headless, ACP, orquestração ou envio automático.
- Sem logotipo oficial: a cor do Antigravity é um azul neutro, porque as diretrizes de marca não foram verificadas.
- `agy login --status` não diz se a conta usa o plano, API key ou ADC.
