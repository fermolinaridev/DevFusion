# Modelos e provedores: descoberta, sincronização e atualização

Um catálogo central de modelos e o estado das CLIs dos três provedores (Claude Code, Codex, Google Antigravity). Ele fica no SQLite, é sincronizado pelas CLIs oficiais e alimenta os seletores de modelo do Dev Orchestrator. Também mostra a versão instalada e a publicada e atualiza cada CLI pelo comando oficial, com a sua confirmação.

Não usa chave de API, não lê credenciais e nunca troca o modelo que você escolheu.

## Fontes oficiais consultadas (2026-12-15)
- Claude Code: https://code.claude.com/docs/en/model-config e https://code.claude.com/docs/en/setup
- Codex: https://learn.chatgpt.com/codex/developer-commands?surface=cli e https://learn.chatgpt.com/codex/models
- Antigravity: https://antigravity.google/docs/cli/reference/ e https://antigravity.google/docs/cli/troubleshooting/

Conferido nas CLIs reais desta máquina (macOS arm64): `claude` 2.1.346 (instalação nativa), `codex-cli` 0.177.4 (npm global) e `agy` 1.5.31.

## Estratégia por provedor

| Provedor | Modelos | Versão publicada | Atualizar |
|---|---|---|---|
| **Codex** | `codex debug models`: JSON com `slug`, `display_name`, `visibility`, `supported_reasoning_levels`, `default_reasoning_level` e `upgrade` (`model`, `retirement_at`). Sem rede, `codex debug models --bundled` (catálogo embutido na CLI). | Registro npm de `@openai/codex` (`dist-tags.latest`) | Instalação npm: `npm install -g @openai/codex@latest`. Homebrew (cask): `brew upgrade --cask codex`. Outras: `codex update`. |
| **Antigravity** | `agy models`: uma linha por modelo (`slug<TAB>nome`), conforme a conta. O esforço vem no fim do slug (`gemini-4-neon-high`) e o app agrupa pelo nome base. | **Sem fonte documentada.** O app mostra "não informada"; a própria CLI se atualiza sozinha em segundo plano. | `agy update` |
| **Claude Code** | **A CLI não lista modelos.** Usa os aliases oficiais (`opus`, `sonnet`, `haiku`, `fable`, sempre o mais recente da família) e os IDs completos da documentação (`claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`, `claude-fable-5-2`, e os anteriores `claude-opus-5-5` e `claude-sonnet-5-5`). Soma os IDs vistos na statusline das suas sessões (`model.id`). | Registro npm de `@anthropic-ai/claude-code` (`dist-tags.latest`) | `claude update` (pela documentação, resolve sozinho instalações nativas, npm, Homebrew e WinGet) |

A consulta ao registro npm (`https://registry.npmjs.org/-/package/<pacote>/dist-tags`) é pública, sem login e sem dados seus. Ela segue a mesma preferência do aviso de versão do app (**Configurações → Atualizações**): desligada essa preferência, não há consulta.

Para o Claude, a lista da documentação é a única parte que exige manutenção. Ela fica em `src/main/models/discovery.ts` (`CLAUDE_DOC_MODELS`, conferida em 2026-12-15). A statusline grava só `model.id` e `model.display_name` num arquivo separado (`usage/claude-model.json`). O arquivo de uso continua só com `rate_limits`.

## Sincronização
- **Quando:** ao abrir o app (depois do System Doctor), a cada 6 horas, depois de atualizar um provedor, quando o Doctor detecta troca de conta (login, logout ou outra conta) e pelos botões **Sincronizar**.
- **Timeout e nova tentativa:** cada comando tem 20 s e uma nova tentativa. O registro npm tem 10 s e uma nova tentativa.
- **Logs:** a saída passa pelo `redact` do `ProcessRunner`, e só o resultado (provedor, estado, versões) vai para o log.
- **Sem rede ou com falha:** o catálogo não é apagado. O app mostra "último catálogo válido" com a data.
- **Novo:** um modelo conta como novo se apareceu depois da primeira sincronização, nos últimos 7 dias. A primeira sincronização é a referência, para não marcar o catálogo inteiro como novidade.
- **Removido:** um modelo que some de uma lista completa fica marcado como "fora da lista oficial", sem ser apagado. Listas parciais (catálogo embutido do Codex, IDs observados) nunca marcam removidos.
- **Descontinuado:** a CLI indica um substituto (`upgrade` do Codex), com data de saída quando houver.
- **Renomeado:** nenhuma CLI informa renomeações. Um modelo renomeado aparece como um removido mais um novo.
- **Avisos:** mudanças viram um evento no chat (Message Bus) e uma notificação do sistema (desligável em Notificações).

## Modelos escolhidos
- Os seletores do Dev Orchestrator (orquestrador e workers por classe) mostram o catálogo, sem os modelos ocultos (`visibility: hide`).
- Antes da primeira sincronização, ou sem CLI, valem as listas-semente de `src/shared/orchestrator.ts`.
- O modelo salvo sempre aparece no seletor, mesmo fora do catálogo, marcado "não listado".
- **Nada é trocado sozinho.** Se um modelo escolhido sumir, for descontinuado ou não estiver no catálogo, aparece um aviso em **Modelos e provedores**. Quando a CLI indica um substituto, há o botão **Usar …**, que só muda aquele lugar.
- **Configurações:** agora aceitam qualquer ID no formato `^[a-z0-9][a-z0-9._-]{0,63}$`. Antes eram uma lista fixa. Esse formato é seguro para os scripts dos workers, e as configurações antigas continuam válidas.
- **Nível de gasto e Eco:** os níveis prontos usam os modelos-semente. Um modelo fora da semente conta como o mais forte, então o Eco troca por um leve, como já fazia com qualquer modelo forte. Os aliases do Claude ficam na posição da própria família.
- **Antigravity:** os esforços aceitos por modelo vêm do catálogo. Um modelo sem variantes de esforço (ex.: `gemini-pro-orchestrator`) é usado sem sufixo.

## Atualização
- **Confirmação:** **Atualizar…** (por provedor) e **Atualizar todos…** pedem confirmação nativa no processo main, com o comando, o método e as versões. Recusada, nada roda.
- **Sessões e workers:** nunca são interrompidos. Se houver sessão ou worker do provedor rodando, a atualização fica **pendente** e roda quando eles terminarem (conferido a cada 30 s). No Windows o executável em uso fica travado, por isso esperar é obrigatório.
- **Validação depois de atualizar:** o System Doctor revalida a versão e o login do provedor, a versão é conferida de novo e o catálogo é ressincronizado. O resultado ("de A para B; login conferido") aparece no cartão, no chat e numa notificação.
- **Preservado:** login, configurações e histórico ficam com cada CLI. O DevFusion só roda o comando oficial e não toca nesses arquivos.
- **Atualização automática:** opcional e desligada por padrão. Ligar pede confirmação. Ela roda o mesmo comando, sem perguntar de novo, quando há versão publicada mais nova (Claude e Codex). Faz uma tentativa por versão publicada, mesmo se falhar, para não entrar em laço. Respeita a mesma espera por sessões e workers.
- **Remoto:** atualizar e mudar a atualização automática só funcionam na própria máquina (perfis remotos de `src/shared/remote.ts`). O celular só vê.

## Arquitetura
- `src/shared/models.ts`: tipos (`CatalogModel`, `ProviderState`, `ModelsSnapshot`), avisos (`modelWarnings`), `applyReplacement` e `selectableModels`.
- `src/main/models/discovery.ts`: parsers validados com Zod (`codex debug models`, `agy models`, dist-tags do npm), lista documentada do Claude e IDs observados.
- `src/main/models/ProviderService.ts`: sincronização, versões, atualização, pendências e auto-update. Injeta runner, fetch, confirmação e Doctor, e é testado com CLIs falsas.
- `src/main/database/repositories/ModelCatalogRepository.ts` e a **migração 7** (`provider_models`, `provider_sync`). Nenhuma coluna guarda credenciais.
- **IPC:** `models:get`, `models:sync`, `providers:update`, `providers:update-all` e o evento `event:models`. `providers:update*` está em `COMPUTER_BLOCKED`, e `providers` em `LOCAL_ONLY_SETTINGS`.
- **Renderer:** `stores/modelsStore.ts` e `components/settings/ProvidersFields.tsx` (Configurações → Modelos e provedores).
- **Configurações:** `providers.autoUpdate` (padrão `false`) e `notifications.providers` (padrão `true`, com default para as configurações antigas).

## Testes
- **Unitários (`tests/unit/models.test.ts`):**
  - parsers com o formato real das CLIs;
  - catálogo (referência, novo, removido sem apagar, descontinuado, ordem, fonte fraca não rebaixa a forte);
  - sincronização dos três provedores;
  - Codex sem rede com `--bundled`;
  - Antigravity sem login;
  - CLI ausente e rede desligada;
  - eventos de catálogo;
  - atualização: recusada, confirmada com revalidação, pendente até o provedor ficar livre, falha com código, todos com uma confirmação, automática sem laço;
  - comando por tipo de instalação do Codex (npm, Homebrew, nativo, Windows);
  - schemas (IDs perigosos recusados, configurações antigas válidas);
  - avisos e substituto;
  - Eco com modelo novo;
  - statusline gravando só o modelo.
- **E2E (`tests/e2e/models.spec.ts`):**
  - com CLIs falsas e registro npm local: versões, nova versão, catálogo, ocultos fora, seletor com modelo novo e "não listado", aviso sem troca, atualizar recusado e confirmado (versão nova revalidada) e auto-update recusado;
  - sem CLIs e sem rede: nada inventado.
- **Fuzz de IPC e perfis remotos:** cobrem os canais novos automaticamente.

## Limitações
- O `codex debug models` fica num subcomando de debug, e o formato do `agy models` não é documentado em detalhe. Se mudarem, o cartão mostra o erro e mantém o último catálogo válido.
- O Claude depende da lista da documentação e dos IDs observados. Um modelo novo do Claude só aparece quando o app é atualizado ou quando você o usa numa sessão (statusline).
- O Antigravity não tem forma documentada de ver a última versão, então não há "nova versão" nem auto-update por ele. A CLI já se atualiza sozinha (`AGY_CLI_DISABLE_AUTO_UPDATE` desliga isso, pela documentação).
- Instalação do Codex pelo Homebrew: a versão publicada vem do npm e pode chegar antes no npm que no cask.
- Não testado com uma atualização real de CLI (exige o seu consentimento). Os testes usam CLIs falsas. Windows e Linux ficam para o CI, como nas outras fases.
