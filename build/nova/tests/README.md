# Banco de testes da Nova

Testes automatizados de defeitos que a Nova já teve e não podem voltar. Rodam:

- **a cada build de pacote/instalador**: a tarefa `nova-tests` roda antes de `vscode-<plataforma>-<arch>[-min]`
  (`build/gulpfile.vscode.ts`); se um teste falhar, o build para;
- **sob demanda**: `npm run test-nova`.

Usam o executor de testes do Node (`node:test`), com TypeScript rodando direto (sem compilar),
como os outros scripts de `build/nova`. Por isso o código testado tem que ser importável sozinho:
arquivos `.ts` sem imports (ou só com imports de arquivos `.ts` também sem imports), como
`src/vs/code/electron-main/novaArgv.ts` e `src/vs/base/common/jsonc.ts`.

## Como acrescentar um teste

1. Criar `build/nova/tests/<assunto>.test.ts` (o comando pega todo `*.test.ts` desta pasta).
2. No topo do arquivo, descrever o defeito: versão, sintoma e causa.
3. Testar o código real: importar do `src/` ou ler o arquivo de onde o valor sai (como
   `build/win32/code.iss`), em vez de copiar o valor para dentro do teste.

## Testes

| Arquivo | Defeito que guarda |
|---|---|
| `argvJson.test.ts` | v0.2.0: o instalador gravava o `argv.json` com CRLF e quebra de linha no fim; na primeira abertura a IDE fechava o objeto antes da hora e acusava erro no `argv.json`. Confere o que o `code.iss` grava (LF/CRLF, com e sem quebra final), a primeira abertura da IDE e o reparo dos arquivos já quebrados. |
| `claudeAutoMode.test.ts` | 03/12/2026: o seletor de modo do Claude Code no modo interativo (PTY) não tinha o modo Auto, o que o usuário usa no dia a dia. Confere o Auto no seletor (na ordem Ask, Auto, Accept Edits, Plan, Bypass Permissions), o `--permission-mode auto` na linha de comando e o rodapé "auto mode on" contando como TUI pronta. |
| `claudeBypassPrompt.test.ts` | 03/12/2026: Claude Code no modo interativo (PTY) com "Bypass Permissions" travava o chat e dava "Timed out waiting for Claude Code interactive session ... to start" depois de 90 s: o aviso "running in Bypass Permissions mode" (No, exit / Yes, I accept) aparece antes do hook SessionStart e ninguém respondia. Confere, com a classe real `ClaudePtyProcess`, a detecção do aviso (também sem espaços, como o PTY desenha), as teclas (Ctrl+N + Enter aceita, Escape recusa) e a confirmação pela IDE. |
| `chatAttachments.test.ts` | 03/12/2026: arquivos e pastas anexados ao chat viravam fichas acima do texto, sem lugar na frase; o "Adicionar Elemento ao Chat" mandava o outer HTML inteiro e todo o CSS, sem dizer qual elemento da página era; a ponte ACP descartava toda referência de texto (os agentes externos recebiam o elemento só como imagem). Confere o que entra no texto e o que o agente recebe (`#file:`, `#folder:`, `#element:`), a ficha escondida, o Backspace, a configuração `nova.chat.inlineAttachments`, o texto do elemento (página, seletor único, texto visível, fonte provável, HTML limitado), a função que roda na página (sobre um DOM falso) e os blocos de texto da ponte ACP. |
| `chatHandoff.test.ts` | 06/12/2026: quando a cota de um agente acabava, não havia como seguir a conversa com outro (cada CLI guarda o próprio histórico). Confere o "Continuar em (com a Conversa)": a conversa escrita turno a turno (mensagens, respostas, uma linha por ferramenta, erros; sem saída de ferramenta nem raciocínio), o corte das conversas longas (fica o 1º turno e os mais recentes), a conversa pega da aba ativa antes da aba nova, o anexo na caixa da aba nova e a ponte mandando o anexo inteiro. O formatador é importado; o resto lê os arquivos reais. |
| `chatTabsOptions.test.ts` | 06/12/2026: num chat de agente (Codex, Claude Code, Antigravity…), depois da 1ª mensagem, ir para outra aba e voltar sumia com os seletores de modelo, força e permissões: a 1ª mensagem troca a sessão provisória pela real, as opções ficavam só na provisória e ela era descartada quando a aba soltava o modelo provisório. Também: num chat com mensagens o seletor de provedores só mostrava o atual, apagado. Confere que as opções passam para a sessão real (e que a busca cai nela) e que os outros provedores aparecem em "Abrir em Nova Aba". Lê os arquivos reais. |
| `mathDollar.test.ts` | 02/12/2026: no Chat, dois preços "R$" na mesma resposta viravam uma fórmula KaTeX (texto entre eles em itálico matemático, sem espaços). O `marked` só passa à extensão o texto a partir do `$`, então a regra que recusa `$` colado numa palavra nunca via o "R". Confere, com a regra real do `markedKatexExtension.ts`, que R$/US$ não abrem fórmula e que fórmulas de verdade continuam abrindo. |
| `openAICompatible.test.ts` | 06/12/2026: "OpenAI Compatible (Deprecated)" pedia nome e chave e abria o `chatLanguageModels.json` com um modelo vazio para preencher à mão; o botão "Instalar Provedores de Modelo" abria o marketplace; uma linha de grupo reaproveitada de uma linha de erro ficava com o ícone de erro. Confere o novo "OpenAI Compatible" (pede só nome, URL e chave; os modelos vêm de `<url>/models` e, se o servidor não lista, o usuário digita os IDs), o registro do provedor, a pergunta dos IDs sem abrir o JSON, o menu sem o obsoleto, o botão "Editar Modelos Manualmente" e o ícone de erro limpo. Lê os arquivos reais. |
| `piperVoices.test.ts` | 03/12/2026: a voz local Piper não baixava ("does not match the expected hash"): as vozes vinham de `main` no Hugging Face e as três pt_BR foram retreinadas lá em novembro de 2026. Confere que o endereço das vozes usa um commit fixo (nunca uma branch) e que os hashes são os desse commit. |
| `nativeAgent.test.ts` | 02/12/2026, fase 1 do agente nativo (fork de `extensions/copilot`): cada corte que um rebase do upstream pode desfazer sem aviso. O core desligava a extensão em todo perfil sem o "chat setup" do Copilot; o Copilot CLI gravava `~/.copilot` no C: e levava o `runtime.node`; a extensão buscava o `vscode-cdn.net` ao iniciar; telemetria, experimentos, acesso anônimo ao GitHub e sessões na nuvem; tarefas auxiliares pedindo modelos do Copilot; sem o CLI, os modelos de chave própria nunca carregavam (ativação em ciclo) e o provedor MCP do GitHub travava o chat em "Ativando extensões MCP". 03/12/2026, fase 2 (marca e telas): extensão como "Nova Agent" (nome, ícone, participantes, traduções pt-BR no formato de pacote de idioma), comandos e menus só do Copilot escondidos, nenhum setup ou login do Copilot no core (barra de título, barra de status, Contas, Adicionar Modelos, chat sem modelo), setup dado como concluído sem esconder as boas-vindas de quem não tem modelo, URLs do Copilot fora do `product.json`, limite de pedidos por resposta com texto e padrão da Nova e sem a pesquisa da Microsoft. Lê os arquivos reais. |
