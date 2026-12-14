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
- **Fonte:** `agy usage --json` (CLI 1.5.22+), comando oficial de leitura. Não conversa com o modelo e não gasta cota. O app consulta a cada 5 minutos, e a cada 30 segundos com o limite semanal ligado e o Antigravity ou um worker rodando.
- **Formato:** a documentação descreve as colunas, não os nomes dos campos. O formato foi conferido com a CLI 1.5.30 numa conta Google AI Pro (2026-12-14): `command.data.groups[]`, cada grupo com `buckets[]` (`window`: `weekly` ou `5h`; `remaining_fraction`; `reset_time` opcional). O app valida esse formato com zod. Se mudar, o card mostra "indisponível" em vez de números inventados.
- **Card:** uma barra por grupo e janela. Gemini vem primeiro; depois **Claude/GPT** (Claude dentro do Antigravity usa a cota do Google, separada da do Claude Code). Uso = 100% − restante.
- O botão **Ver cota no terminal (/usage)** continua: digita `/usage` no terminal do Antigravity; quem envia é você.
- **Limite semanal:** vale para o Antigravity. Conta o grupo de modelos mais gasto. Ao atingir, encerra a sessão do Antigravity, para os workers dele e bloqueia novos (`orchestrator/agy.blocked`, consultado pelo script do worker).

## Dev Orchestrator
O Antigravity pode ser o **orquestrador** (centro) e receber tarefas como **worker** (coluna direita, embaixo dos workers do Codex). Tudo usa recursos oficiais da CLI, conferidos com a CLI real nesta máquina.

### Como worker
- **Comando:** `agy -p "<instruções do worker + tarefa>" --output-format stream-json --model <modelo>-<esforço> --mode accept-edits --sandbox --settings '{"toolPermission":"proceed-in-sandbox"}'`, rodado na pasta da tarefa pelo script `orchestrator/devfusion-agy-worker.sh`.
- **Permissões:** `accept-edits` edita só dentro da pasta da tarefa (o Antigravity bloqueia fora do workspace por padrão). Comandos de terminal rodam no sandbox oficial sem pedir aprovação (`proceed-in-sandbox`). O `--settings` vale só para a sessão e nunca é gravado pela CLI. Nunca usa `--dangerously-skip-permissions` nem `--mode auto`.
- **Monitor:** o card lê os eventos oficiais do modo headless (`step_update` para comandos e edições, `result` para status, resposta e tokens). Pode ser parado um a um, e **Parar tudo** encerra todos.
- **Modelos:** os nomes de `agy models`. O esforço vira sufixo do modelo (`gemini-4-neon-high`) e é ajustado ao que cada modelo aceita (Carbon e Claude vão até "alto").
- **Padrão por classe:** trivial Gemini 4 Hydrogen baixo, rotina Hydrogen médio, complexa Gemini 4 Neon alto, crítica Neon muito alto. Os níveis de gasto e o Eco também valem.
- **Instruções do worker:** a CLI não tem flag de prompt de sistema no modo headless, então as instruções do worker vão no começo do prompt.

### Como orquestrador
- **Instruções:** a CLI não tem flag de prompt de sistema. O caminho oficial é um **agente personalizado**: o app grava `~/.gemini/config/agents/devfusion-orchestrator.md` (Markdown com frontmatter, formato da documentação) a cada início e abre `agy --agent devfusion-orchestrator --model <modelo> --add-dir <pasta de pedidos>`.
- **Ferramentas do orquestrador:** ler código, buscar, rodar comandos e perguntar (`view_file`, `list_dir`, `grep_search`, `find_by_name`, `run_command`, `command_status`, `send_command_input`, `ask_question`, `read_url_content`, `search_web`). Sem ferramentas de escrita: a implementação vai para os workers. Os nomes são os internos da CLI 1.5.30, conferidos no evento `init`; com um nome desconhecido a CLI pode travar.
- **Pedidos de worker:** o terminal do Antigravity roda isolado. No Windows, com permissões restritas, o Git Bash não abre (`NtCreateDirectoryObject … 0xC0000022`) e nada fora do projeto pode ser gravado. Por isso o orquestrador não dispara o worker direto:
  1. roda o script de pedido (`powershell -NoProfile -ExecutionPolicy Bypass -File …\devfusion-dispatch.ps1` no Windows, `sh …/devfusion-dispatch.sh` no macOS/Linux), com aprovação sua no terminal;
  2. o script grava o pedido na pasta `orchestrator/requests` (liberada com `--add-dir`) e espera;
  3. o DevFusion (`WorkerBroker`) valida provedor (`codex` ou `antigravity`), classe, pasta e tarefa, e roda o mesmo script de worker que Claude e Codex usam;
  4. a resposta (texto e código de saída) volta pelo mesmo arquivo.
- **Workers disponíveis:** Codex e Antigravity. Workers do Claude ficam desligados com o Antigravity no centro, como com o Codex (decisão de termos: subagentes do Claude só com o Claude Code no centro).
- **ai-memory:** sem harness para o Antigravity; com ele no centro, a memória fica de fora da sessão.
- **Primeira vez:** a TUI do Antigravity mostra a configuração inicial e o aceite dos termos e do uso de dados. Isso é com você; o DevFusion não responde por você.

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
  - uso por `agy usage --json` (formato real), limite semanal com o Antigravity e contagem antiga;
  - orquestrador (agente personalizado, `--add-dir`, PowerShell no Windows), worker (script real com CLI falsa) e pedidos pelo `WorkerBroker` (`tests/unit/antigravityOrchestrator.test.ts`);
  - chat "todos os abertos";
  - tarefas;
  - migração de um banco v5 com dados;
  - configurações antigas;
  - limite semanal;
  - uso indisponível.
- **E2E (`tests/e2e/antigravity.spec.ts`):**
  - agentes visíveis (1, 2, 3) e persistência;
  - Dev Orchestrator com o Antigravity no centro e coluna de workers;
  - card de uso;
  - caminho configurado;
  - com CLI falsa: Doctor, três sessões, chat para todos, encaminhamento e login.
- Testes com CLI falsa rodam no CI de macOS e Linux; no Windows são pulados, como os demais do projeto.
- O CI cobre Windows, Linux, macOS Apple Silicon e macOS Intel.

## Limitações
- CLI real testada só no Windows (`npm run test:real`, com PATH mínimo). Passaram a detecção no local oficial, a versão, o status da conta e a abertura e o encerramento num PTY junto com o Claude Code e o Codex.
- Ainda não testados com a CLI real: sessão com conta conectada, macOS e Linux. Os testes de sessão, login e três agentes usam uma CLI falsa.
- O formato de `agy usage --json` foi conferido na prática, não documentado: se o Google mudar, o card fica "indisponível" até o app ser ajustado.
- No modo lado a lado continua sem automação: o envio é o seu Enter. Headless só nos workers do Dev Orchestrator; ACP não é usado.
- Testado com a CLI real só no Windows: worker pelo script, e orquestrador em `-p` disparando um worker pelo pedido (`DEVFUSION_REAL_PROMPTS=1`). A TUI interativa do orquestrador não foi testada de ponta a ponta, porque a primeira abertura pede o aceite dos termos, que é seu.
- Os nomes internos das ferramentas do orquestrador e o formato do uso podem mudar com versões novas da CLI.
- Sem logotipo oficial: a cor do Antigravity é um azul neutro, porque as diretrizes de marca não foram verificadas.
- `agy login --status` não diz se a conta usa o plano, API key ou ADC.
