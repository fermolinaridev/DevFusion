# Manual do DevFusion (beta 0.3.0)

O DevFusion roda o **Claude Code** e o **Codex** lado a lado, pelas CLIs oficiais e com as suas assinaturas (Claude Pro/Max e ChatGPT Plus/Pro). Não usa API keys nem servidor próprio.

## 1. Instalar

Baixe na página de **Releases** do repositório o arquivo do seu sistema e o `SHA256SUMS.txt`.

### Confira o arquivo (recomendado)
Os instaladores da beta **não têm assinatura de código**. Confira se o arquivo é o publicado:

- Windows (PowerShell): `Get-FileHash .\DevFusion-0.3.0-beta.1-win-x64.exe -Algorithm SHA256`
- macOS: `shasum -a 256 DevFusion-0.3.0-beta.1-mac-arm64.dmg`
- Linux: `sha256sum DevFusion-0.3.0-beta.1-linux-x64.AppImage`

O valor tem que ser igual à linha do arquivo em `SHA256SUMS.txt`.

### Windows 10/11 (x64)
1. Execute `DevFusion-…-win-x64.exe`. O SmartScreen pode mostrar "O Windows protegeu o computador": clique em **Mais informações → Executar assim mesmo**.
2. A instalação é **por usuário** (não pede administrador); você pode escolher a pasta.
3. Abra pelo menu Iniciar → **DevFusion**.

### macOS 13+ (Apple Silicon: `arm64`; Intel: `x64`)
1. Abra o `.dmg` e arraste o **DevFusion** para **Aplicativos**.
2. Na primeira abertura o macOS bloqueia (app sem Apple Developer ID). Abra **Ajustes do Sistema → Privacidade e Segurança** e clique em **Abrir Mesmo Assim** (ou clique com o botão direito no app → **Abrir**).

### Linux (x64)
- **AppImage**: `chmod +x DevFusion-…-linux-x64.AppImage` e execute.
- **Debian/Ubuntu**: `sudo apt install ./DevFusion-…-linux-x64.deb`; o app fica em `/opt/DevFusion`.
- Ubuntu 24.04+: se o app não abrir por causa do sandbox, o AppArmor pode estar bloqueando namespaces de usuário; prefira o `.deb`, que instala o auxiliar de sandbox com as permissões corretas.

## 2. Primeiro uso
1. O **System Doctor** roda a cada abertura e verifica sistema, Git, Claude Code, Codex, Google Antigravity (opcional), contas, rede, Node.js e o terminal integrado.
2. O que faltar pode ser instalado pelo próprio app (**Instalar…**). Ele mostra a origem oficial e o comando e pede a sua confirmação. Scripts baixados da internet nunca são executados pelo app: ele mostra o comando para você rodar no seu terminal.
3. **Login**: use **Fazer login** no card do agente. O comando oficial (`claude auth login` / `codex login` / `agy login`) abre no terminal integrado e no navegador. O DevFusion nunca lê seus tokens.
4. Escolha a pasta do projeto (**Abrir projeto**) e inicie os agentes.

## 3. Usando
- **Terminais**: cada agente roda no próprio terminal. Pedidos de confiança ("trust this folder") e de aprovação são respondidos por você, no terminal.
- **Colar no terminal**: Ctrl+V, Ctrl+Shift+V ou Shift+Insert no Windows/Linux; ⌘V no macOS. O texto só é enviado com o seu Enter.
- **Chat compartilhado**: o texto é **colado** no terminal do agente; quem envia é o seu Enter.
- **Encaminhar**: selecione texto num terminal (no Codex, segure ⌥ Option no macOS ou Shift no Windows/Linux) e use **Encaminhar**.
- **Tarefas desenvolvedor/revisor**, **Git Worktrees** (um branch por agente), **editor**, **histórico** e **uso dos planos**: veja a barra lateral. Atalhos: ⌘/Ctrl+Shift+/.
- **Parar tudo** encerra todos os agentes e os processos filhos.
- **Google Antigravity** (opcional): instale a CLI oficial `agy` pelo comando que o System Doctor mostra (Windows: `irm https://antigravity.google/cli/install.ps1 | iex`; macOS/Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`), clique em **Revalidar** e em **Fazer login** (conta Google). Na barra de modo, **Agentes** escolhe quais colunas aparecem (1 a 3). A cota do Antigravity aparece em Uso dos planos (por grupo de modelos) e conta no limite semanal; ele também pode ser orquestrador ou worker do Dev Orchestrator. Detalhes e solução de problemas: [22-ANTIGRAVITY.md](22-ANTIGRAVITY.md).

- **Limite semanal** (abaixo dos terminais): ligue e escolha quanto da cota semanal aceita gastar, por exemplo 15%. Se a semana está em 8%, o agente para em 23%, ou um pouco antes se o ritmo recente indicar que o próximo passo passaria.
  - Claude, Codex e Antigravity têm contas separadas. Ao atingir, só a sessão daquele agente é encerrada, e ela não inicia de novo até você aumentar o limite ou clicar em **Recomeçar**. Com o Codex ou o Antigravity no limite, o orquestrador também não dispara novos workers dele.
  - A contagem começa quando você liga e continua ao reabrir o app. **Recomeçar** conta a partir do uso atual.
  - Os números são os oficiais da conta inteira: gastos fora do DevFusion também contam. O do Claude chega depois da primeira resposta; o do Codex é lido a cada 30 segundos enquanto ele trabalha. Entre uma leitura e outra o gasto pode passar um pouco do limite.

## 4. Dev Orchestrator
No topo da área dos agentes, escolha **Modo → Dev Orchestrator**. A tela vira três colunas:
- **Esquerda**: agentes do Claude Code trabalhando.
- **Centro**: o orquestrador, que é o Claude Code (Opus 5.6, esforço alto), o Codex (GPT-6.2-Astra, esforço alto) ou o Google Antigravity (Gemini 4 Neon, esforço alto), à sua escolha.
- **Direita**: agentes do Codex (em cima) e do Antigravity (embaixo) trabalhando.
- **Telas 3 ou 4** (na barra de modo): com 4, cada provedor ganha a própria coluna — Claude | orquestrador | Codex | Antigravity.

Clique em **Iniciar orquestrador** e diga o que precisa. Ele classifica cada tarefa (trivial, rotina, complexa, crítica) e dispara workers com o modelo e o esforço da classe. Por exemplo, tarefa trivial vai para Claude Sonnet com esforço baixo; complexa vai para Opus alto ou GPT-6.2-Astra alto.

Cada card mostra modelo, esforço, tarefa, status, tempo e o resultado. Workers do Codex e do Antigravity podem ser parados um a um; **Parar tudo** encerra o orquestrador e todos os workers.

- **Gasto de tokens** (embaixo do Modo): Ultra baixo, Médio, Alto, Muito alto ou Ultra, e o botão **Eco**, que reduz o gasto em qualquer nível. Abra **Modelos neste nível** para ver o que cada tarefa vai usar. Nos níveis prontos, tarefa difícil usa modelo forte até no Ultra baixo.
- O roster (modelo e esforço por classe, usado no nível Alto) e o limite de workers simultâneos ficam em **Configurações → Dev Orchestrator**.
- Workers gastam a cota do seu plano.
- Aprovações de permissão continuam com você, no terminal do orquestrador. Com o Codex como orquestrador, cada worker pede aprovação para rodar fora do sandbox.
- Com o Codex ou o Antigravity como orquestrador, workers do Claude ficam desligados (decisão de termos do DevFusion).
- Com o Antigravity como orquestrador, cada worker é um pedido ao DevFusion: você aprova o comando no terminal dele e o DevFusion dispara o worker. Na primeira abertura, a TUI do Antigravity pede a configuração inicial e o aceite dos termos; responda você.
- O orquestrador não faz commit, push nem merge sem você pedir. Trabalho em paralelo vai para worktrees separados, e integrar é decisão sua.
- No Windows, precisa do Git for Windows (Git Bash).

## 5. Memória compartilhada (opcional, ai-memory)
O [ai-memory](https://github.com/akitaonrails/ai-memory) (projeto de terceiros) guarda a memória do trabalho num servidor local e permite que o Codex continue de onde o Claude parou.
1. Instale pelo System Doctor ou em **Configurações → Memória compartilhada → Instalar…**.
2. No **seu terminal**, rode `ai-memory setup`. Ele mostra o plano e pergunta antes de criar o serviço e configurar os agentes.
3. Em Configurações, ligue **Iniciar Claude Code e Codex via `ai-memory run`** e confirme no diálogo.
Na primeira vez, o ai-memory instala hooks e MCP nas configurações do Claude Code e do Codex, e prompts e chamadas de ferramentas passam a ser capturados por ele. Para parar, desligue a opção.

Para o Codex continuar de onde o Claude parou:
- Abra o `codex` uma vez no seu terminal e escolha **Trust all and continue** nos hooks novos.
- Exporte `AI_MEMORY_AUTH_TOKEN` no ambiente de onde abre o DevFusion. É a única variável com token que o app repassa às CLIs, e ele nunca lê o arquivo do token.

## 5b. Acesso pela rede de casa (celular e outro computador)
Desligado por padrão. Só funciona na rede local (Wi-Fi ou cabo de casa); fora de casa ainda não.
1. Na máquina que vai ser acompanhada ou controlada: **Configurações → Acesso pela rede de casa → Ligar o acesso remoto** e confirme. Se o sistema perguntar sobre o firewall, permita só em **redes privadas**.
2. **Celular:** clique em **Parear celular** e leia o QR code com a câmera. O navegador avisa uma vez que o certificado não é conhecido. Confira que o endereço é o que aparece embaixo do QR e aceite. No celular dá para:
   - ver os agentes, o orquestrador, os workers, as tasks e o uso dos planos;
   - mudar o nível de gasto, o modo Eco e o limite semanal;
   - usar **Parar tudo**.

   O celular não tem acesso a terminal, editor nem git.
3. **Outro computador:** clique em **Parear computador**. No outro DevFusion, abra **Configurações → Controlar outra máquina**, digite o endereço, a porta e o código e clique em **Parear**, depois em **Abrir**. A janela "Máquina (remoto)" controla tudo da outra máquina. As confirmações (merge, remover worktree etc.) aparecem na sua tela. Instalar e mudar o acesso remoto só funcionam sentado na máquina.
4. **Revogar** tira o acesso de um aparelho na hora. **Desconectar**, na faixa do topo, derruba quem está conectado agora.

Detalhes e limitações: [21-FASE10-ACESSO-REMOTO.md](21-FASE10-ACESSO-REMOTO.md).

## 6. Atualizações
Em **Configurações → Atualizações**, o app consulta a lista pública de releases no GitHub (no máximo uma vez por dia; pode ser desligado) e avisa na barra de status. Ele **não baixa nada**: **Abrir página da versão** leva à release, e você baixa, confere o SHA-256 e instala por cima.

## 6b. Modelos e provedores
Em **Configurações → Modelos e provedores** você vê, para Claude Code, Codex e Google Antigravity: versão instalada, versão publicada, conta, modelos disponíveis (os novos em destaque) e a última sincronização.
- **Sincronizar** atualiza a lista de modelos pelas CLIs oficiais. Isso também acontece ao abrir o app, a cada 6 horas e quando você troca de conta. Sem internet, fica a última lista válida.
- **Modelos novos:** aparecem sozinhos nos seletores do Dev Orchestrator. O modelo que você escolheu nunca é trocado. Se ele sair da lista ou for descontinuado, aparece um aviso com **Usar …** quando há substituto.
- **Atualizar…** roda o comando oficial da CLI depois da sua confirmação. **Atualizar todos…** faz o mesmo para todas, com uma confirmação. Se o agente ou um worker dele estiver rodando, a atualização espera ele terminar. Login, configurações e histórico continuam com cada CLI.
- **Atualizar automaticamente** é opcional e começa desligado. Ao ligar, o app pede confirmação.
- **Antigravity:** a versão publicada não aparece porque a CLI não informa. Ela já se atualiza sozinha.

## 7. Onde ficam os dados
| Item | Windows | macOS | Linux |
|---|---|---|---|
| Banco, configurações, worktrees | `%APPDATA%\DevFusion` | `~/Library/Application Support/DevFusion` | `~/.config/DevFusion` |
| Logs (sanitizados, 3 × 1 MB) | `…\DevFusion\logs` | `…/DevFusion/logs` | `…/DevFusion/logs` |

Nenhuma senha, token ou API key dos provedores é armazenada pelo DevFusion. Com o acesso remoto, ficam em `…/DevFusion/remote` o certificado da máquina, os aparelhos pareados (só o hash da chave de cada um) e, no computador que controla outro, a chave daquela máquina, cifrada pelo chaveiro do sistema. Para relatar um problema use **Configurações → Exportar diagnóstico**. O arquivo sai sem e-mails, tokens ou caminhos da sua pasta pessoal.

## 8. Desinstalar
- **Windows**: Configurações → Aplicativos → DevFusion → Desinstalar.
- **macOS**: arraste o app de Aplicativos para o Lixo.
- **Linux**: `sudo apt remove devfusion`, ou apague o AppImage.

A desinstalação **não apaga** seus dados (tabela acima). Apague a pasta manualmente se quiser remover histórico e configurações. O Claude Code, o Codex e o ai-memory são programas separados e continuam instalados.

## 9. Limitações da beta
- Sem assinatura de código (avisos do SmartScreen/Gatekeeper).
- Google Antigravity integrado pela documentação oficial e testado só com uma CLI falsa; sem leitura automática da cota.
- Windows e Linux validados por testes automatizados; ainda sem teste manual em máquinas reais.
- O app não automatiza a conversa entre os agentes. No modo lado a lado todo envio é confirmado por você. No Dev Orchestrator quem dispara os workers é o próprio agente oficial, e o app só mostra (decisão de projeto e termos dos provedores).
