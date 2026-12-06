# Fase 10 — Acesso pela rede de casa (celular e computador ↔ computador)

Status: **implementada no macOS** (testada em localhost, na rede local desta máquina e com duas instâncias do app; **falta o teste no celular de verdade e entre o Mac e o PC**, ver § Resultados) · Plano aprovado pelo usuário em 2026-11-28 com as recomendações D1–D4 · Pedido do usuário (2026-11-28):
- ver o que o DevFusion está fazendo pelo celular;
- mexer no PC estando no Mac, e no Mac estando no PC;
- **por enquanto só na rede de casa**;
- sem API paga, só pela rede.

## O que o usuário pediu, por aparelho
| Aparelho | Pode fazer | Não pode fazer |
|---|---|---|
| **Celular** | Ver o que os agentes estão fazendo (status, orquestrador, cards dos workers, tasks) · ver o uso dos planos e do limite semanal · **controlar o limite** (ligar/desligar, mudar os pontos, nível de gasto, modo Eco) · **Parar tudo** (sugestão minha, para emergências) | Terminal, mandar mensagem a agente, iniciar agente, editor, git, configurações em geral |
| **Outro computador** (Mac ↔ PC) | **Tudo** que dá para fazer na própria máquina: terminais ao vivo (digitar), iniciar e parar agentes, orquestrador, tasks, explorer, editor, worktrees, histórico, uso e limite | Instalar dependências e ligar/desligar o próprio acesso remoto na outra máquina (só sentado nela) |

Fora de casa (Tailscale) fica para depois, numa fase própria. O desenho abaixo já deixa isso possível sem refazer nada.

## Inspeção (2026-11-28)
- Hoje o app não abre nenhuma porta de rede. A única comunicação é a IPC Electron, com 60 canais tipados em `src/shared/ipcChannels.ts` e validados com Zod em `ipcContracts.ts`.
- O terminal já tem replay e ack (`terminal:replay`, `terminal:ack`). O espelho remoto usa o mesmo mecanismo de controle de fluxo.
- O uso dos planos (`usage:get`) e o limite semanal (`WeeklyBudget`, `src/shared/budget.ts`) já existem. Os campos `spend` e `eco` ficam em `settings.orchestrator`.
- Instalação e criação de worktree pedem **confirmação nativa** (`confirmNative`) na própria máquina. Merge e ligar o ai-memory também.
- Dependências de produção hoje: só `node-pty` e `zod`. Não há biblioteca de WebSocket, QR code nem certificado.
- `src/shared/redact.ts` já mascara e-mail, chaves `sk-`, JWT, `Bearer`/`token`/`password` e UUID.

## Arquitetura
```
 Celular (navegador)                      PC com DevFusion (cliente)
 página leve servida pelo Mac             janela "Mac (remoto)" = mesma interface
   │ HTTPS + eventos (SSE)                  │ renderer → IPC → main do PC
   │ cookie do aparelho                     │ main do PC → WSS (certificado fixado) + token
   ▼                                        ▼
 ┌─────────────────────── Mac com DevFusion (servidor) ──────────────────────────┐
 │ RemoteServer (desligado por padrão, só IPs de rede privada)                   │
 │  ├─ autenticação: token por aparelho (guardado só o hash), perfil celular/PC  │
 │  ├─ allowlist de canais por perfil  →  MESMOS handlers e schemas Zod da IPC   │
 │  ├─ eventos: agentes, workers, uso, limite, terminal (só perfil computador)   │
 │  └─ registro de auditoria: quem, quando, qual ação                            │
 └───────────────────────────────────────────────────────────────────────────────┘
```
O mesmo vale ao contrário: o PC é servidor e o Mac é cliente. Cada DevFusion pode ser servidor, cliente ou os dois.

### Peças
1. **`RemoteServer` (main)**
   - Escuta só quando o usuário liga, em Configurações → Acesso remoto.
   - Recusa conexões de IP fora das faixas privadas (`10/8`, `172.16/12`, `192.168/16`, `fe80::/10`, `fd00::/8`) e nunca escuta numa interface com IP público.
   - Porta fixa configurável, padrão **47321**.
2. **Despacho único**
   - Os handlers que hoje respondem à IPC passam a ser registrados numa tabela `canal → {schema, handler, perfis}`.
   - A IPC local e o servidor remoto usam a mesma tabela, então não existe um segundo caminho que pule validação.
   - Canal fora da allowlist do perfil recebe `403`, e o pedido fica no registro de auditoria.
3. **Pareamento**
   - Na máquina servidora: "Parear aparelho" → escolhe o perfil (celular ou computador).
   - Aparece um **QR code** (celular) ou um **código de 8 caracteres** (computador). Os dois valem 1 uso e expiram em **2 minutos**.
   - Ao parear, o aparelho recebe um token aleatório de 32 bytes. O servidor guarda só o SHA-256 desse token, com o nome do aparelho, o perfil, a data de criação e o último acesso.
   - Na lista de aparelhos dá para **revogar** cada um, e a conexão aberta cai na hora.
   - 5 códigos errados seguidos travam o pareamento por 5 minutos.
4. **Celular: página leve**
   - Entrada separada no build (`src/remote-web/`), em React, sem CDN, com CSP rígida, servida pelo próprio DevFusion.
   - Telas: resumo (agentes e orquestrador), workers, tasks, uso e limite, e um botão **Parar tudo** com confirmação na própria página.
   - O token fica em **cookie `HttpOnly; Secure; SameSite=Strict`**, nunca na URL depois do pareamento. A URL do QR carrega só o código de uso único.
   - Atualização ao vivo por **SSE** (eventos do servidor). O celular **não recebe o fluxo do terminal**. A saída resumida dos workers passa por `redact()` antes de sair.
5. **Computador ↔ computador**
   - No DevFusion cliente: "Conectar a outra máquina" → endereço + código.
   - O cliente guarda o token com `safeStorage` do Electron (chaveiro do sistema). É uma chave do próprio DevFusion, não credencial de provedor. O cliente também guarda a **impressão digital do certificado** do servidor (fixação no primeiro uso) e recusa a conexão se ela mudar.
   - Abre uma **janela nova** "Mac (remoto)" com a mesma interface. O preload dessa janela manda as chamadas para o main do cliente, e só o main fala com a outra máquina. O renderer nunca vê o token.
   - Terminal remoto: bytes do PTY em WebSocket, com o mesmo ack/backpressure. O que você digita vai como digitação sua: o DevFusion só repassa as teclas e não decide nada, igual ao terminal local.
6. **Confirmações nativas com acesso remoto**
   - Ações que hoje abrem confirmação nativa (criar worktree, merge etc.) abrem o diálogo **na máquina onde você está** (o cliente), com o nome da máquina remota no título.
   - A máquina servidora registra a confirmação na auditoria.
   - Instalação de dependências e ligar/desligar o acesso remoto ou o ai-memory **não funcionam pela rede**. Essas só sentado na máquina.
7. **Avisos na máquina servidora**
   - Enquanto alguém está conectado, aparece uma faixa "Conectado: PC-Fernando (computador)" com o botão **Desconectar**.
   - Opção "manter o computador acordado enquanto houver agentes rodando" (`powerSaveBlocker`, desligada por padrão).

### Allowlist por perfil (resumo)
| Perfil | Canais |
|---|---|
| celular | `app:get-info`, `agents:list`, `workers:list`, `tasks:list`, `usage:get`, `usage:refresh`, `dashboard:get`, limite semanal (estado, ligar/desligar, pontos, recomeçar), `settings:set` **só** para `orchestrator.spend` e `orchestrator.eco`, `agents:stop-all`, `workers:stop` |
| computador | todos, menos `installer:*`, `docs:open`, `logs:open-folder`, `worktrees:open-folder`, `diagnostics:export`, as chaves de configuração do acesso remoto e do ai-memory, e `workspace:choose` (o diálogo de pasta abriria na outra máquina; no lugar dele entra a lista de recentes e um campo de caminho validado) |

## Decisões (aprovadas pelo usuário em 2026-11-28: "Aprovo, pode começar")
| # | Decisão | Recomendo | Alternativa |
|---|---|---|---|
| D1 | **Criptografia na rede de casa** | **HTTPS/WSS com certificado autoassinado** gerado na primeira vez. No celular aparece um aviso de "site não seguro" **uma vez** e você aceita. Entre computadores não aparece aviso, por causa do certificado fixado. | HTTP sem criptografia: mais simples, mas qualquer aparelho na sua rede que capture o tráfego vê o token e o terminal. |
| D2 | **Dependências novas** (exigem seu OK para instalar) | `ws` (WebSocket, sem código nativo), `qrcode` (QR na tela) e `selfsigned` (gerar o certificado). São 3 pacotes conhecidos, com a versão fixada e auditados. | Sem dependências: `openssl` do sistema para o certificado (no Windows só existe via Git Bash), código digitado em vez de QR, e SSE + POST também para o terminal (latência pior). |
| D3 | **Botão Parar tudo no celular** | Sim, com confirmação na página. | Celular só vê e controla o limite. |
| D4 | **Achar a outra máquina** | Digitar o IP que aparece na tela de pareamento (sem dependência). | Descoberta automática na rede (mDNS/Bonjour): exige mais uma dependência e, no Windows, o Bonjour. |

## Critérios de aceitação
| # | Critério | Como será verificado |
|---|---|---|
| R1 | Com o acesso remoto desligado (padrão), nenhuma porta abre | Unitário + `lsof`/`netstat` no teste real |
| R2 | Ligar pede confirmação nativa explicando o que fica exposto; recusar não muda nada | E2E |
| R3 | O servidor recusa IP fora das faixas privadas e não escuta em IP público | Unitário (filtro de endereços) |
| R4 | Pareamento: código de uso único, expira em 2 min, trava após 5 erros; o servidor guarda só o hash do token | Unitários |
| R5 | Revogar derruba a conexão aberta na hora, e o token antigo passa a receber 401 | Integração (servidor HTTPS real em localhost) |
| R6 | Celular vê agentes, workers, tasks, uso e limite ao vivo; muda limite, nível de gasto e Eco; Parar tudo encerra tudo | E2E com Playwright em viewport de celular + teste real no seu iPhone/Android |
| R7 | Perfil celular **não** acessa terminal, editor, git nem outros canais (403 + auditoria) | Unitário da allowlist para **todos** os canais |
| R8 | Saída que vai para o celular passa por `redact()` | Unitário |
| R9 | Computador cliente controla a outra máquina: digita no terminal, inicia e para agentes e o orquestrador, cria tasks, abre o editor | E2E com **duas instâncias** do DevFusion na mesma máquina (pastas de dados separadas) e CLIs falsas |
| R10 | Certificado fixado: se a impressão digital mudar, o cliente recusa e explica | Integração |
| R11 | Confirmações nativas aparecem no cliente; instalar e ligar/desligar o acesso remoto ou o ai-memory pela rede é recusado | E2E |
| R12 | Faixa "Conectado: …" com Desconectar na máquina servidora; auditoria lista as ações remotas | E2E |
| R13 | Token nunca aparece em log, URL (após o pareamento) nem no renderer | Unitário + busca no log do teste |
| R14 | **Teste real Mac ↔ PC na sua rede**, nos dois sentidos, mais o celular | Manual, guiado por mim, com você nas duas máquinas. Registro o resultado real aqui. |

## Implementação
| Peça | Arquivo |
|---|---|
| Tipos, faixas privadas, allowlist por perfil, estado do celular | `src/shared/remote.ts` |
| Certificado autoassinado (EC P-256, 2 anos, SAN com os IPs da rede — exigência do iOS), aparelhos (hash SHA-256 do token), pareamento (uso único, 2 min, trava após 5 erros), prova HMAC | `src/main/remote/credentials.ts` |
| Servidor HTTPS + WSS (só IPs privados, cabeçalhos de segurança, SSE do celular, limite de tentativas, fila máxima por cliente) | `src/main/remote/RemoteServer.ts` |
| Cliente computador → computador (certificado fixado, token no chaveiro, reconexão) | `src/main/remote/RemoteClient.ts` |
| Montagem (status, QR, estado resumido do celular) | `src/main/remote/RemoteHub.ts` |
| Quem chamou pela rede (para a confirmação aparecer no lugar certo) | `src/main/remote/caller.ts` |
| Página do celular (HTML/CSS/JS sem bibliotecas, embutida no main com `?raw`) | `src/main/remote/web/` |
| Janela remota: o preload é o mesmo; o main repassa as chamadas daquela janela pela rede | `src/main/ipc/registerIpc.ts`, `src/main/index.ts` |
| Interface: Configurações → Acesso pela rede de casa / Controlar outra máquina; faixas "Conectado" e "Você está controlando" | `src/renderer/components/remote/` |

Detalhes que mudaram em relação ao plano, descobertos na implementação:
- **Fixação do certificado.** O plano previa o `ca` do TLS. No Node puro funcionou, mas no Node do Electron um certificado autoassinado de servidor não é aceito como raiz ("unable to verify the first certificate"). Agora o cliente abre o TLS, compara a impressão digital SHA-256 com a do pareamento e só então envia o primeiro byte (token incluído).
- **Pareamento do computador.** O cliente envia `HMAC(código, impressão digital vista)` em vez do código. Um intermediário com outro certificado não consegue gerar a prova sem saber o código.
- **Eventos para o celular.** O celular recebe só um aviso "mudou" e busca o estado resumido de novo. O conteúdo nunca vai no evento.
- **Controle de fluxo do terminal.** O ack do terminal remoto é ignorado e o controle fica com a janela local. Um cliente lento demais (fila acima de 16 MB) é desconectado e reconecta.
- **Revogar.** O WebSocket fecha com o código 4401 e o cliente não tenta reconectar. "Desconectar" usa o código 4000: derruba na hora, e o celular volta sozinho ao reabrir a página. Para tirar o acesso de vez, revogue.

## Resultados dos testes (2026-11-28, macOS arm64)
| # | Status | Evidência |
|---|---|---|
| R1 | ✅ | E2E: desligado = porta livre; desligar fecha a porta. Unitário: `sync()` desligado → nada escutando |
| R2 | ✅ | E2E: recusar no diálogo nativo não liga nem abre porta |
| R3 | ✅ | Unitário: 19 casos de endereço (públicos, 172.32, 100.64/CGNAT e IPv4 mapeado recusados); `8.8.8.8` na lista de escuta é descartado; teste real: só escutou em `192.168.15.77` e o loopback ficou fechado |
| R4 | ✅ | Unitários: uso único, expiração, trava após 5 erros, arquivo sem o segredo |
| R5 | ✅ | Integração (HTTPS/WSS reais): celular revogado recebe 401; computador revogado cai na hora e não reconecta. E2E: celular volta à tela de pareamento |
| R6 | ✅ (falta o aparelho real) | E2E com janela de navegador de 390×844: pareia pelo link do QR (o código sai da URL), mostra agentes ao vivo, muda nível de gasto, Eco e limite semanal na máquina, e Parar tudo encerra o agente |
| R7 | ✅ | Unitário percorre **todos** os 70 canais por perfil; E2E: `terminal:write` pelo celular → `REMOTE_BLOCKED`, nada chega ao terminal |
| R8 | ✅ | Estado do celular passa por `redact()` (tarefa, atividade e saída dos workers, título das tasks) |
| R9 | ✅ | E2E com duas instâncias: o "PC" pareia, abre a janela remota, inicia o Claude no "Mac" e digita no terminal dele (o eco aparece nas duas telas); Parar tudo pelo PC encerra no Mac |
| R10 | ✅ | Integração: certificado novo na mesma porta → cliente recusa com a mensagem de certificado mudado |
| R11 | ✅ | E2E: apagar histórico pela janela remota abre a confirmação **no PC** (no Mac o diálogo falharia o teste); instalar pela rede → `REMOTE_BLOCKED` |
| R12 | ✅ | E2E: faixa "Conectado pela rede" no Mac com nome, perfil e IP; auditoria grava `remote.pair`, `remote.connect`, `remote.call`, `remote.blocked`, `remote.revoke` |
| R13 | ✅ | Unitário: o log de pareamento e conexão não contém o token nem o código; o renderer nunca recebe o token (fica no main, cifrado pelo `safeStorage`) |
| R14 | ⏳ **pendente, depende de você** | Celular de verdade (Safari/Chrome) e Mac ↔ PC (Windows) na sua rede. Feito por mim: teste real na rede local desta máquina (`DEVFUSION_REAL_TESTS=1`, `tests/real/remoteLan.test.ts`) |

Totais locais: **207 unitários** (33 novos do acesso remoto), **50 E2E** (3 novos), 3 testes do app empacotado (o de conteúdo foi atualizado para as dependências novas) e 1 teste real novo (`tests/real/remoteLan.test.ts`). `npm audit --omit=dev`: 0 vulnerabilidades.

Dependências instaladas com o seu OK (D2), com a versão fixa: `ws@8.23.0`, `qrcode@1.5.4`, `selfsigned@5.5.0`, e `@types/ws` e `@types/qrcode` só para desenvolvimento. No `ws` escolhi a 8.23.0, de 16 dias atrás, e não a 8.23.1, de 1 dia.

## Como usar
1. **Na máquina que vai ser controlada:** Configurações → Acesso pela rede de casa → **Ligar** (confirme no diálogo). Se o sistema perguntar sobre o firewall, permita só em **redes privadas**.
2. **Celular:** clique em **Parear celular**, leia o QR com a câmera e aceite o aviso de certificado uma vez. O endereço precisa ser o desta máquina, mostrado embaixo do QR. Salve a página na tela inicial, se quiser.
3. **Outro computador:** na máquina a ser controlada, clique em **Parear computador**. No outro, abra Configurações → Controlar outra máquina, digite o IP, a porta e o código e clique em **Parear**, depois em **Abrir**.
4. Para tirar o acesso de um aparelho: **Revogar**. Para derrubar quem está conectado agora: **Desconectar** na faixa do topo.

## Riscos e limitações
- **Rede de casa não é rede confiável por definição:** visitante no Wi-Fi, TV ou aparelho IoT comprometido. Por isso são obrigatórios token por aparelho, TLS (D1), limite de tentativas e revogação.
- **Perfil computador = controle total:** quem tem o token de um computador pareado manda nos agentes da outra máquina. Se um computador for perdido, revogue o pareamento dele.
- **Termos:** o acesso remoto só repassa o que **você** digita e clica. Não entra nenhuma automação nova sobre o Claude Code, e a decisão da Fase 0 continua valendo.
- **Firewall:** na primeira vez o Windows (e às vezes o macOS) pergunta se libera a porta. É você que responde.
- **Máquina dormindo:** com o computador dormindo não há acesso. A opção de manter acordado é só enquanto há agentes rodando.
- **Fora de casa:** não funciona nesta fase, de propósito. Fica para depois com Tailscale, sem abrir porta no roteador.
- O IP da máquina pode mudar (DHCP). Hoje o cliente guarda o IP do pareamento: se ele mudar, pareie de novo (ou fixe o IP da máquina no roteador). Editar o endereço sem parear de novo fica para depois.
- Se o arquivo do certificado for apagado (ou o app reinstalado do zero), o certificado muda e os computadores precisam parear de novo. Isso é de propósito (R10).
- Linux sem chaveiro (`basic_text`): o cliente recusa guardar a chave de outra máquina.
- O tamanho do terminal segue a última janela que mudou de tamanho (local ou remota).
- No celular o pareamento não tem fixação de certificado: o navegador não deixa a página conferir a impressão digital. Pareie em casa, conferindo o endereço.
- Windows: o código é o mesmo, mas o acesso remoto ainda não foi testado no Windows. Os E2E de terminal são pulados no Windows, como nas fases anteriores.
