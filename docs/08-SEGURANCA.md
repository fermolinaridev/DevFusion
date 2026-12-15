# Segurança, testes e distribuição

## Níveis de permissão
1. Leitura; 2. desenvolvimento em arquivos autorizados; 3. comandos/testes permitidos; 4. delegação; 5. autonomia limitada. Níveis são políticas do produto, não garantias de isolamento de processos.

Electron: contextIsolation=true, nodeIntegration=false, sandbox do renderer quando compatível, CSP restritiva, preload mínimo, canais IPC allowlist e Zod, validar remetente e argumentos. Não carregar conteúdo remoto privilegiado. Executar processos com argumentos separados e sem concatenação de shell; preservar sandbox e aprovações nativas de cada CLI. Não enviar teclas para aprovar prompts automaticamente. Restrições de filesystem precisam de mecanismo real do SO ou sandbox da CLI, não apenas validação textual do orquestrador. Nunca afirmar isolamento que não existe.

Proteção de .env e credenciais; redigir logs; tratar saída e conteúdo do repositório como dados não confiáveis. Não transmitir dados desnecessários ao outro provedor. Exigir aprovação para operações destrutivas, instalação, acesso fora de workspace e merge. Limitar rodadas, tempo, concorrência e mensagens. Botão de parada geral encerra tarefas e processos controlados com tratamento por plataforma. Não contornar limites de assinatura.

## Testes
- Unitários: detectores, parsers, schemas, política de permissões, scheduler, loop guard, caminhos.
- Integração: CLIs simuladas, PTY, SQLite/migrações, Git temporário, erro e cancelamento; separar testes reais opcionais com assinatura.
- E2E: primeira execução, ambiente incompleto, instalação cancelada, sessão individual, dois terminais, modo manual, revisão, recuperação, parada geral.
- Segurança: IPC inválido, comandos perigosos, path traversal, symlinks, injeção shell, segredo em saída, conteúdo malicioso de agente.
- Compatibilidade: Windows prioritário, homologação macOS/Linux, módulos nativos compilados para versão Electron/arquitetura alvo.

## Distribuição
Electron Builder: .exe Windows, .dmg macOS, AppImage ou pacote Linux. Builds por plataforma, assinatura/notarização quando aplicável, checksums, releases e atualizações verificadas. Validar instaladores em máquinas limpas e documentar requisitos específicos. Native addons (node-pty/SQLite) requerem atenção à ABI. Não incluir credenciais ou CLIs sem verificar direitos de redistribuição; usar instaladores oficiais assistidos.

Implementado na Fase 8 ([18-FASE8-DISTRIBUICAO.md](18-FASE8-DISTRIBUICAO.md)): Electron Fuses (sem RunAsNode/NODE_OPTIONS/inspect; integridade do asar), pacote verificado por teste (sem credenciais, testes ou CLIs de terceiros), releases em rascunho com SHA-256 e aviso de versão com URL validada. Integração opcional com o ai-memory documentada em [19-AI-MEMORY.md](19-AI-MEMORY.md).

Fase 9 ([20-FASE9-ORQUESTRADOR.md](20-FASE9-ORQUESTRADOR.md)):
- O Dev Orchestrator não dá ao app nenhum poder novo sobre os agentes. A automação parte do agente oficial, e o DevFusion só lê arquivos de eventos (hooks oficiais do Claude Code e saída JSONL do `codex exec`) para exibir.
- Os eventos contêm prompts e ficam na pasta de dados do app; são apagados ao iniciar uma nova sessão do orquestrador.
- Workers do Codex usam o sandbox oficial (`workspace-write`), nunca `--dangerously-bypass-approvals-and-sandbox` (verificado por teste).
- Exceção à allowlist de ambiente, por decisão do usuário: `AI_MEMORY_AUTH_TOKEN` é repassado se exportado; nenhum outro token ou API key.

Fase 10 ([21-FASE10-ACESSO-REMOTO.md](21-FASE10-ACESSO-REMOTO.md)): primeira porta de rede do app, **desligada por padrão**.
- Ligar exige confirmação nativa. O servidor escuta e aceita só endereços privados (RFC 1918, loopback, link-local); CGNAT e IPs públicos são recusados.
- HTTPS/WSS com certificado autoassinado gerado na máquina. Entre computadores o certificado fica fixado no pareamento e o token só sai depois de conferir a impressão digital.
- Pareamento de uso único (2 min, trava após 5 erros). Token por aparelho, com só o hash SHA-256 guardado. Revogação imediata e limite de tentativas por IP.
- Allowlist por perfil antes do mesmo roteador Zod da IPC:
  - **celular:** só ver, limite, nível de gasto, Eco e Parar tudo;
  - **computador:** tudo, menos instalar, diálogos de arquivo, abrir coisas na outra tela e as configurações de acesso remoto, ai-memory e caminhos das CLIs.
- Confirmações nativas aparecem na máquina de quem controla. O celular nunca confirma nada.
- O cookie do celular é `HttpOnly; Secure; SameSite=Strict`. POST exige a origem da própria página. A página tem CSP sem scripts inline e monta tudo com `textContent`. O estado do celular passa por `redact()`.
- Auditoria das ações remotas. O token nunca vai para log, URL (depois do pareamento) ou renderer; o do cliente fica no `safeStorage`.


## Google Antigravity
- **Execução:** só a CLI oficial `agy`, com argumentos separados (sem shell) e o mesmo ambiente em lista fixa das outras CLIs. `GEMINI_API_KEY`, `AGY_ADC_AUTH` e afins não são repassados.
- **Credenciais:** login e credenciais ficam com a CLI (chaveiro do sistema). O DevFusion não lê tokens, cookies, Keychain nem Gerenciador de Credenciais.
- **Flags e modos nunca usados:** `--dangerously-skip-permissions`, `--mode auto`, modo headless e ACP. O preset "somente leitura" usa `--mode plan`.
- **Instalação:** scripts remotos de instalação nunca são executados pelo app.
- **Migração 6:** recria tabelas com `foreign_keys` desligado só durante a transação e confere `foreign_key_check` antes do COMMIT. Se houver referência quebrada, desfaz tudo.

## Modelos e provedores
Detalhes em [23-MODELOS-PROVEDORES.md](23-MODELOS-PROVEDORES.md).
- **Descoberta:** só comandos oficiais de leitura (`codex debug models`, `agy models`, `--version`) e a API pública do registro npm (sem login, ligada à preferência de verificar versões). Nenhuma credencial, token ou arquivo de login é lido.
- **Validação:** saídas das CLIs passam por Zod, e IDs de modelo por `^[a-z0-9][a-z0-9._-]{0,63}$`, um formato seguro para os scripts dos workers.
- **Atualizar:** comandos fixos (`claude update`, `codex update`, `npm install -g @openai/codex@latest`, `brew upgrade --cask codex`, `agy update`), sem shell, com confirmação nativa no main e auditoria. Sessões e workers nunca são interrompidos.
- **Remoto:** atualizar e o auto-update são bloqueados pelo acesso remoto.
- **Modelos escolhidos:** nunca trocados sem ação do usuário.
