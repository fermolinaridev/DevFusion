# Changelog

Todas as versões foram validadas no macOS (arm64). Windows e Linux passam a ser verificados pelo CI a partir da 0.2.0-beta.1.

## Não lançado — Colar no terminal (Windows/Linux)
- **Ctrl+V, Ctrl+Shift+V e Shift+Insert colam texto** no terminal dos agentes. Antes, o xterm transformava o Ctrl+V em ^V e cancelava a colagem. Sem texto copiado (ex.: imagem), a CLI continua recebendo o ^V.
- **Colagens grandes** (mais de 65.536 caracteres) vão em partes; antes eram recusadas sem aviso.

## Não lançado — Claude 5.6
- **Opus 5.6 e Sonnet 5.6** no catálogo, nos padrões do Dev Orchestrator e nos níveis de gasto. O 5.5 continua disponível.
- **Migração 8**: as escolhas do Claude já salvas passam de 5.5 para 5.6, uma única vez, com o mesmo esforço. Codex e Antigravity não mudam.

## Não lançado — Modelos e provedores
- **Catálogo de modelos** sincronizado pelas CLIs oficiais e guardado no SQLite (migração 7). Detalhes em [docs/23-MODELOS-PROVEDORES.md](docs/23-MODELOS-PROVEDORES.md).
  - Codex: `codex debug models`, com `--bundled` sem rede.
  - Antigravity: `agy models`.
  - Claude Code, que não lista modelos: aliases e IDs da documentação mais os IDs vistos na statusline.
  - Sincroniza ao abrir, a cada 6 h, depois de atualizar, ao trocar de conta e pelo botão. Sem rede, vale o último catálogo válido.
- **Seletores do Dev Orchestrator** leem o catálogo: um modelo novo aparece sozinho, e o modelo salvo nunca é trocado. Modelo removido ou descontinuado vira aviso, com o botão **Usar …** quando a CLI indica substituto. As configurações aceitam IDs novos, e as antigas continuam válidas.
- **Configurações → Modelos e provedores:** versão instalada e publicada (registro npm para Claude e Codex), login, modelos (novos em destaque), última sincronização, **Atualizar…**, **Atualizar todos…** e atualização automática opcional (desligada por padrão; ligar pede confirmação).
- **Atualização:** usa o comando oficial (`claude update`, `codex update` ou npm/Homebrew conforme a instalação, `agy update`), com confirmação nativa.
  - Com sessão ou worker do provedor rodando, fica pendente; nada é interrompido.
  - Depois, revalida versão e login no System Doctor e ressincroniza os modelos.
  - Avisos no chat e notificação do sistema (nova opção em Notificações).
- **Acesso remoto:** atualizar CLIs só na própria máquina; o celular só vê.

## Não lançado — Google Antigravity
- **Google Antigravity como terceiro agente**, pela CLI oficial `agy` e login com a conta Google (`agy login`). Sem API keys e sem automação: o envio continua sendo o seu Enter. Detalhes em [docs/22-ANTIGRAVITY.md](docs/22-ANTIGRAVITY.md).
- **System Doctor:** checks opcionais "Google Antigravity" (`agy --version`) e "Conta Google (Antigravity)" (`agy login --status`).
  - Os instaladores oficiais (PowerShell, Prompt de Comando, `install.sh`) aparecem só como instrução, nunca executados pelo app.
  - Detecta a CLI em `%LOCALAPPDATA%\agy\bin` e `~/.local/bin`, mesmo fora do PATH, e aceita caminho configurado.
- **Lado a lado:** escolha de 1 a 3 agentes visíveis (padrão: Claude Code e Codex).
  - Chat com destino "Todos os abertos", e Debate/Debug colam em todos os agentes abertos.
  - Encaminhar com seletor de destino; tarefas com revisor escolhível; worktrees para o Antigravity; atalho ⌘/Ctrl+Shift+3.
- **Uso dos planos:** cota do Antigravity lida por `agy usage --json` (Gemini e Claude/GPT, semanal e 5 horas), com formato validado. O botão `/usage` continua.
  - O limite semanal vale para o Antigravity (grupo de modelos mais gasto).
- **Dev Orchestrator com o Antigravity:** orquestrador por agente personalizado (`--agent`) e worker pelo modo headless oficial (`agy -p`, edição só na pasta, terminal no sandbox).
  - Nova coluna de workers do Antigravity, roster e níveis de gasto com modelos Gemini.
  - Opção **Telas: 3 ou 4** na barra de modo: com 4, Claude | orquestrador | Codex | Antigravity, uma coluna para cada.
  - Com o Antigravity no centro, os workers são pedidos ao DevFusion (`WorkerBroker`), porque o terminal dele é isolado (no Windows o Git Bash não abre nele). Testado com a CLI real no Windows.
- **Banco:** migração 6 amplia os CHECKs de `agents` e `worktrees` sem apagar registros. O executor de migrações ganhou o procedimento seguro do SQLite para recriar tabelas.
- **CI:** matriz com macOS Apple Silicon (`macos-latest`) e Intel (`macos-15-intel`), com E2E e app empacotado.

## Não lançado — Fase 10 (acesso pela rede de casa)
- **Acesso pela rede de casa**, desligado por padrão. Ligar pede confirmação nativa. Só escuta e só aceita conexões de endereços privados da rede local, com HTTPS/WSS e um certificado gerado na própria máquina.
- **Celular:** pareia por QR code e abre uma página no navegador, sem instalar app. Mostra agentes, orquestrador, workers, tasks e uso dos planos ao vivo, e controla o limite semanal, o nível de gasto e o modo Eco. Tem **Parar tudo**. Não tem acesso a terminal, editor nem git.
- **Computador ↔ computador:** pareia por código e abre uma janela "Máquina (remoto)" com o DevFusion inteiro da outra máquina (terminais ao vivo, agentes, orquestrador, tasks, editor, worktrees). O certificado fica fixado e a chave é guardada no chaveiro do sistema.
  - As confirmações aparecem na máquina de quem está controlando.
  - Instalar e mudar o acesso remoto, o ai-memory ou os caminhos das CLIs só funcionam na própria máquina.
- Cada aparelho tem um token próprio; o servidor guarda só o hash. Revogar derruba na hora. Faixa "Conectado pela rede" com Desconectar, e auditoria das ações remotas.
- Dependências novas: `ws`, `qrcode`, `selfsigned` (versões fixas).

## Não lançado — Fase 9 (Dev Orchestrator)
- Modo **Dev Orchestrator**: três colunas, com workers do Claude, o orquestrador e workers do Codex.
  - O orquestrador é o Claude Code (Opus 5.5, esforço alto) ou o Codex (GPT-6.2-Astra, esforço alto), iniciado com flags oficiais.
  - Recebe instruções de gerente de projeto e um roster de workers por classe de tarefa (trivial, rotina, complexa, crítica) com modelo e esforço configuráveis.
  - Workers do Claude são subagentes oficiais (`--agents`). Workers do Codex usam `codex exec --json` por um script gerado, com limite de simultâneos.
  - O app só observa (hooks oficiais e arquivos de eventos) e mostra os cards. Parar tudo encerra o orquestrador e os workers.
- ai-memory: `AI_MEMORY_AUTH_TOKEN` é repassado às CLIs quando o usuário o exporta (MCP do ai-memory no Codex). Com a integração ligada, só o orquestrador passa por `ai-memory run`; os workers do Codex rodam direto. Corrige o erro `409 workstream is already active` que fazia os workers saírem com código 1.
- **Nível de gasto de tokens** (Ultra baixo, Médio, Alto, Muito alto, Ultra) e botão **Eco** na barra de modo: mudam modelo e esforço por classe de tarefa e o orquestrador é informado do nível. Nos níveis prontos, tarefa complexa ou crítica continua em modelo forte.
- **Limite de gasto semanal**: barra abaixo dos terminais para liberar uma parte da cota semanal por provedor. Ao chegar no limite, ou perto dele pelo ritmo recente, o agente é encerrado e não reinicia até aumentar ou recomeçar.
- **Windows**: Dev Orchestrator disponível pelo Git Bash. Corrigidos o início do Claude instalado via npm ("Argumento com caractere não permitido para cmd.exe") e o uso do plano do Codex, que ficava em "Consultando…" (`spawn EINVAL`).
- Teste real opcional do orquestrador (envia prompts): `DEVFUSION_REAL_TESTS=1 DEVFUSION_REAL_PROMPTS=1`.

## 0.3.0-beta.1 — Fase 8 (distribuição)
- Instaladores: Windows (NSIS por usuário, sem administrador), macOS (`.dmg` arm64 e x64, assinatura ad-hoc) e Linux (AppImage e `.deb`). Sem assinatura de código; `SHA256SUMS.txt` publicado em cada release.
- Endurecimento do binário com Electron Fuses: sem `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` e `--inspect`; asar com validação de integridade e carregamento exclusivo.
- Pacote enxuto: só código compilado, `node-pty` (binário da própria plataforma) e `zod`.
- System Doctor: nova checagem "Terminal integrado (PTY)".
- Aviso de nova versão pelo GitHub Releases (só avisa; nada é baixado sozinho; desligável).
- Integração opcional com o [ai-memory](https://github.com/akitaonrails/ai-memory): detecção e servidor no Doctor, instalação assistida e agentes iniciados via `ai-memory run` (desligada por padrão, liga com confirmação).
- Statusline do Claude no app empacotado exige Node.js externo (o card explica).
- CI empacota e testa o app empacotado no Windows e no Linux; workflow de release cria rascunho com instaladores testados.
- Manual do usuário (`docs/MANUAL.md`).

## 0.2.0-beta.1 — Fase 7 (estabilidade)
- Revisão de segurança: fuzz de todos os canais IPC, confirmação para links ocultos (OSC 8) no terminal, sandbox global do Electron, variáveis de teste ignoradas no app empacotado, `dompurify` corrigido (0 alertas no `npm audit`).
- Recuperação: renderer que cai é recarregado sem matar agentes (terminais reanexados, controle de fluxo zerado); exceções do main registradas; banco ilegível preservado com opção de mover para o lado.
- Logs em arquivo (sanitizados, rotação 3 × 1 MB) e "Exportar diagnóstico" para relatos da beta.
- Testes: cobertura medida (85% instruções / 90% linhas em main+shared), testes reais opcionais (`npm run test:real`), CI no GitHub Actions (Windows + Linux).
- Correções achadas pelo CI: banco no Windows (handle aberto em erro, WAL preservado, caminhos 8.3) e Linux (CLIs e E2E recebem `DISPLAY`/D-Bus para login pelo navegador e chaveiro; recuperação do renderer não depende do motivo da queda e tem limite contra laço; testes não abrem navegador nem gerenciador de arquivos de verdade).

## 0.1.x — Fases 0 a 6
- **Fase 0**: prova de conceito das CLIs oficiais com assinatura (sem API keys).
- **Fase 1**: Electron + React + TypeScript, IPC seguro, SQLite com migrações.
- **Fase 2**: System Doctor, onboarding e instalação assistida com consentimento.
- **Fase 3**: Claude Code e Codex em terminais integrados, login oficial, Parar tudo.
- **Fase 4 (v0.1.0, MVP)**: chat compartilhado com encaminhamento manual, desenvolvedor/revisor com aprovação humana.
- **Painel de uso dos planos** (5 h e semanal) pelas fontes oficiais.
- **Fase 5**: Git Worktrees, Explorer, diff, conflitos previstos, integração e desfazer com confirmação.
- **Fase 6**: editor Monaco, Dashboard, histórico pesquisável, modos Debate/Debug, atalhos, notificações.
