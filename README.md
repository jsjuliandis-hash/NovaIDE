# Nova IDE

[![Licença: GPL-3.0](https://img.shields.io/badge/licen%C3%A7a-GPL--3.0-blue)](LICENSE.txt)
[![Apoie via Pix](https://img.shields.io/badge/apoie-via%20Pix-32BCAD?logo=pix&logoColor=white)](https://livepix.gg/juliandis)

A **Nova IDE** é um editor de código baseado no [Code - OSS](https://github.com/microsoft/vscode) (o código aberto do VS Code), feito para trabalhar com agentes de IA. O navegador integrado que você vê pode ser controlado pelos agentes. Assim o ciclo fecha: **o agente edita o código → a página atualiza → o agente vê o resultado → corrige**. A interface vem em português do Brasil.

## Recursos

- **Navegador integrado para agentes.** O mesmo navegador que aparece na IDE fica disponível por um servidor MCP local, uma API REST, a CLI `nova-browser` e um endpoint CDP compatível com o Playwright (`connectOverCDP`). O acesso é só local, com token, e a navegação é limitada a `localhost` por padrão.
- **Dev server automático.** Ao abrir um projeto frontend (Vite, Next, Angular...), a IDE sobe o servidor de desenvolvimento e abre o `localhost` no navegador integrado.
- **Agentes externos no Chat.** OpenCode, Claude Code, Codex CLI, Antigravity CLI e Grok CLI conversam pelo painel de Chat via Agent Client Protocol, com seletor de modelo, busca e favoritos. Cada agente recebe um manual da IDE para abrir arquivos, imagens e diffs no próprio editor.
- **Abas de chat simultâneas.** Várias sessões rodando ao mesmo tempo, cada uma com seu modelo. Por exemplo, um modelo forte planeja e um gratuito executa. Os logos das empresas aparecem ao lado dos modelos.
- **Ditado por voz.** Microfone com a sua própria chave do Groq ou do Gemini, e modo "apertar para falar" (segure `Alt+Q`, solte para enviar).
- **Leitura das respostas em voz alta.** O padrão são as vozes neurais do Edge TTS, grátis e sem chave, que funcionam logo na primeira vez. A voz local Piper (offline) pode ser escolhida e é baixada quando for usada. Azure, Google, ElevenLabs e Amazon Polly funcionam com a sua chave. A fala automática pode ser ligada em cada aba de chat separadamente.

## Instalar

O instalador para **Windows x64** (`NovaIDESetup.exe`) fica na página de [Releases](https://github.com/jsjuliandis-hash/NovaIDE/releases). Linux e macOS ainda não têm build oficial.

### Requisitos do PC

| Item | Obrigatório? | Para quê |
|---|---|---|
| Windows 10 ou 11, 64 bits (x64) | sim | o instalador só roda em Windows 10 ou mais novo |
| 4 GB de RAM (8 GB recomendados) e ~1 GB livre em disco | sim | a IDE e o navegador integrado (Chromium) |
| Internet | sim, para os agentes | os agentes de IA rodam na nuvem dos provedores; a leitura em voz alta padrão (Edge TTS) é online; o pacote de voz Piper, se escolhido, é baixado no primeiro uso |
| [Node.js LTS](https://nodejs.org/) (inclui `npm` e `npx`) | sim | os agentes Claude Code e Codex sobem pelo `npx`; a CLI `nova-browser` e os dev servers (Vite, Next...) usam o Node |
| [Git for Windows](https://git-scm.com/download/win) | sim | controle de versão (painel Source Control) e clonar projetos |
| CLIs dos agentes | opcional | só as dos agentes que você for usar (tabela abaixo) |

CLIs dos agentes suportados pelo Chat da Nova:

| Agente | Como a Nova instala (botão "Instalar" do Chat) | Login (uma vez, num terminal) |
|---|---|---|
| Claude Code (Anthropic) | npm `@anthropic-ai/claude-code@stable` | `claude` e depois `/login` |
| Codex CLI (OpenAI) | winget `OpenAI.Codex` (reserva: npm `@openai/codex`) | `codex login` |
| Antigravity CLI (Google) | script oficial `irm https://antigravity.google/cli/install.ps1 \| iex` | `agy acp --login` (conta Google, com a cota do plano Google AI) |
| OpenCode | winget `Anomaly.OpenCode` (reserva: npm `opencode-ai`) | `opencode auth login` |
| Grok CLI (xAI) | winget `xAI.GrokBuild` (reserva: npm `@xai-official/grok`) | `grok login` |

As CLIs vêm do winget quando ele tem o pacote: o lançador do npm de algumas delas abre o executável sem esconder a janela, e qualquer programa que chame a CLI em segundo plano faz um terminal aparecer na tela.

A lista completa, no formato que o instalador lê, está em [`requirements.txt`](requirements.txt) (não é um arquivo do pip).

### Passo a passo

1. Baixe o `NovaIDESetup.exe` da última versão em [Releases](https://github.com/jsjuliandis-hash/NovaIDE/releases) e execute. O instalador é por usuário (não pede administrador). Como ainda não é assinado digitalmente, o SmartScreen pode avisar: clique em **Mais informações → Executar assim mesmo**.
2. Escolha o idioma da IDE (português do Brasil ou inglês) e as opções de atalho e de `PATH`.
3. Na última página, deixe marcada a opção **"Verificar e instalar as dependências"**. Abre uma janela que confere o que falta no PC:
   - pergunta se deve instalar o que falta dos **obrigatórios** (Node.js LTS e Git, pelo `winget`);
   - mostra as **CLIs dos agentes** numeradas e pergunta quais instalar (`1,3`, `T` para todas as que faltam ou Enter para nenhuma), com `npm install -g`;
   - no fim, lista os comandos de login de cada CLI instalada.
4. Faça o login das CLIs que instalou (tabela acima) e **abra a Nova IDE de novo** para ela enxergar os programas novos no `PATH`.
5. No Chat, escolha o agente no seletor ao lado de "Local". As chaves de API (NVIDIA, OpenRouter, voz) ficam no cofre da IDE: comando **"Nova Agents: Definir Chave de API"**.

Para rodar o assistente de dependências de novo: menu Iniciar → **"Nova IDE - Instalar Dependências"**, ou

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Nova IDE\nova-setup\install-deps.ps1"
```

Sem o `winget` (Windows 10 antigo), instale o "Instalador de Aplicativo" pela Microsoft Store ou baixe o Node.js e o Git pelos links da tabela; o assistente abre a página de download quando não acha o `winget`.

Para instalar sem janelas (empresas, scripts): `NovaIDESetup.exe /VERYSILENT /IDELANG=pt-br`. Nesse modo o assistente não roda; instale as dependências com `winget install OpenJS.NodeJS.LTS Git.Git` e `npm install -g <pacotes>`.

### Aviso: antivírus e falso positivo no `runtime.node`

Alguns antivírus acusam um arquivo da instalação como ameaça. O Kaspersky, por exemplo, já o classificou como "Cavalo de Troia" e o colocou em quarentena:

```
<pasta da instalação>\resources\app\node_modules.asar.unpacked\@github\copilot-sdk-win32-x64\prebuilds\win32-x64\runtime.node
```

**É um falso positivo.** Esse arquivo é o módulo nativo do agente Copilot que já vem no Code - OSS. Ele faz parte do pacote [`@github/copilot-sdk`](https://www.npmjs.com/package/@github/copilot-sdk), publicado pela GitHub no npm sob a licença MIT. A Nova IDE não altera o funcionamento dele.

**Por que ele é marcado:**

- É um binário nativo grande (cerca de 91 MB) que inicia processos e acessa a rede, um perfil que as heurísticas dos antivírus tratam com desconfiança.
- Nos primeiros instaladores, o arquivo ia **sem assinatura digital**. A compilação herdada do VS Code regrava os dados de versão dos módulos nativos e, para isso, removia a assinatura original da GitHub. No VS Code oficial, a Microsoft assina os arquivos de novo depois disso, mas a Nova IDE não tem certificado de assinatura. A partir de 24/09/2026, a compilação da Nova deixa intactos os arquivos que já vêm assinados, e o `runtime.node` sai do instalador exatamente como a GitHub o publica.

**Como conferir:** no PowerShell, `Get-AuthenticodeSignature <arquivo>` deve mostrar `Valid` e `CN="GitHub, Inc."`, e `Get-FileHash <arquivo>` deve dar o mesmo SHA-256 do arquivo do pacote `@github/copilot-sdk-win32-x64` do npm, na versão declarada no `package.json` da Nova (`copilotRuntimeVersion`). Para a versão `1.0.15-unstable.35663726336.gcb2a8cc`, o SHA-256 é `B6B4348251D29A31FA0A3EDEE0709ECCDE69307B4814E10152DB72FFFA0BE8A6`. Como o código da Nova é aberto, também dá para compilar o instalador você mesmo (veja abaixo).

**O que fazer se o antivírus acusar:**

1. Restaure o arquivo da quarentena e adicione a pasta de instalação da Nova IDE às exclusões do antivírus.
2. Se quiser, envie o arquivo ao fabricante como falso positivo (no Kaspersky: [opentip.kaspersky.com](https://opentip.kaspersky.com/)). Isso ajuda os próximos usuários.

Sem esse arquivo, o agente Copilot embutido não funciona. Os agentes externos (OpenCode, Claude Code, Codex CLI, Antigravity CLI e Grok CLI) não dependem dele.

## Compilar a partir do código

Requisitos (Windows 10/11 x64):

- **Node.js 24.18.0** (versão do `.nvmrc`; com o nvm-windows: `nvm install 24.18.0` e `nvm use 24.18.0`);
- **Visual Studio 2022 Build Tools** com a carga "Desenvolvimento para desktop com C++" e o componente **Spectre-mitigated libs**;
- **Python 3**;
- Git com `core.autocrlf false` e `core.longpaths true`;
- a pasta do repositório num caminho **sem espaços nem acentos** (ex.: `C:\dev\NovaIDE`);
- 16 GB de RAM recomendados.

```powershell
npm ci
npm run electron                 # baixa o Electron
npm run gulp copy-codicons
npm run compile                  # ou "npm run watch" durante o desenvolvimento
node build/nova/devNls.ts pt-br  # traduções pt-BR do modo de desenvolvimento
scripts\nova-dev.bat <pasta-do-projeto>
```

Use sempre o `scripts\nova-dev.bat` com uma pasta para abrir a IDE em desenvolvimento. Ele prepara o ambiente e, sem pasta, a janela abre vazia.

## Contribuir

Bugs, ideias e pull requests são bem-vindos nas [issues](https://github.com/jsjuliandis-hash/NovaIDE/issues) deste repositório. Duas convenções mantêm a Nova fácil de atualizar com o VS Code:

- de preferência, a lógica nova fica em extensões embutidas (`extensions/nova-*`);
- toda alteração em arquivo que veio do VS Code leva o comentário `// NOVA`.

## Apoie o projeto

A Nova IDE é gratuita e de código aberto. Se ela te ajuda, uma doação via Pix sustenta o desenvolvimento:

[![Apoie via Pix no Live Pix](https://img.shields.io/badge/Doar%20via%20Pix-Live%20Pix-32BCAD?style=for-the-badge&logo=pix&logoColor=white)](https://livepix.gg/juliandis)

A IDE também mostra esse convite ao abrir. Quem preferir pode desligá-lo na configuração `nova.donation.showOnStartup` e abrir quando quiser pelo comando **Apoiar a Nova IDE**.

## Licença e créditos

- A Nova IDE é distribuída sob a [GNU GPL, versão 3 ou posterior](LICENSE.txt) (GPL-3.0-or-later); o texto completo da licença está em [LICENSE](LICENSE).
- Baseada no [Code - OSS](https://github.com/microsoft/vscode), © Microsoft Corporation, licença MIT ([LICENSE-VSCODE-MIT.txt](LICENSE-VSCODE-MIT.txt)). Avisos de componentes de terceiros em [ThirdPartyNotices.txt](ThirdPartyNotices.txt).
- Logos das empresas dos modelos: [lobe-icons](https://github.com/lobehub/lobe-icons) (MIT) e [simple-icons](https://github.com/simple-icons/simple-icons) (CC0). Veja [LOGOS-LICENSE.txt](extensions/nova-agent-bridge/media/LOGOS-LICENSE.txt).
- Voz local: [Piper](https://github.com/rhasspy/piper) (MIT), baixado na primeira vez que é usado.

A Nova IDE não é afiliada à Microsoft. "Visual Studio Code" e "VS Code" são marcas da Microsoft Corporation.

---

## English

**Nova IDE** is a code editor based on Code - OSS, built for AI agents. The integrated browser you see is exposed to agents through a local MCP server, a REST API, a CLI and a CDP endpoint, so an agent can edit code, look at the page and fix it. Nova IDE also runs external agents in the Chat view (OpenCode, Claude Code, Codex CLI, Antigravity CLI, Grok CLI) in parallel tabs, with voice dictation and read-aloud. The UI defaults to Brazilian Portuguese. Licensed under GPL-3.0-or-later.

**Install (Windows 10/11 x64):** run `NovaIDESetup.exe` from [Releases](https://github.com/jsjuliandis-hash/NovaIDE/releases). It needs **Node.js LTS** and **Git**; the agent CLIs (Claude Code, Codex, Antigravity, OpenCode, Grok) are optional. On its last page the installer offers a dependency assistant that reads [`requirements.txt`](requirements.txt), installs the missing required items with `winget` and asks which agent CLIs to install with `npm`. Run it again from the Start menu ("Nova IDE - Install Dependencies"), then sign in to each CLI and restart the IDE.

**Antivirus note:** some antivirus products (e.g. Kaspersky) flag `resources\app\node_modules.asar.unpacked\@github\copilot-sdk-win32-x64\prebuilds\win32-x64\runtime.node` as a trojan. It is a false positive: the file is the native runtime of the built-in Copilot agent from GitHub's MIT-licensed `@github/copilot-sdk` package. Early installers shipped it unsigned, because the build inherited from VS Code rewrote its version info and removed GitHub's signature; since 2026-09-24 the build keeps already-signed files intact, so it ships byte-identical to GitHub's signed file. Restore it from quarantine and exclude the install folder, or report it to the vendor as a false positive. If Nova IDE helps you, you can [support it via Pix](https://livepix.gg/juliandis).
