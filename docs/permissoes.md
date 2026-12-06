# Permissões do agente no chat

Quando você pede algo ao **Nova Agent**, ele usa ferramentas: lê e edita arquivos, roda comandos no terminal, abre páginas no navegador integrado, chama servidores MCP. As **permissões** decidem quais dessas ações ele faz sozinho e quais esperam a sua aprovação.

O modo fica no seletor abaixo da caixa do chat, ao lado de **Nova Agent** (por exemplo, **Aprovações Padrão**). Cada aba de chat guarda o seu modo.

## Os modos

| Modo | O que acontece |
|---|---|
| **Aprovações Padrão** | O agente segue as regras de aprovação configuradas. Quando nenhuma regra se aplica, ele pergunta antes de agir. **Comandos de terminal sempre pedem a sua aprovação** (regra da Nova IDE). É o modo recomendado. |
| **Ignorar Aprovações** | Todas as chamadas de ferramenta são aprovadas automaticamente, **inclusive comandos de terminal**. Se algo falhar, o agente tenta de novo. |
| **Autopilot (Versão Prévia)** | Tudo o que o **Ignorar Aprovações** faz e, além disso, o agente continua trabalhando sozinho até terminar a tarefa. Pode gastar mais pedidos ao modelo. |

> **Cuidado:** nos modos **Ignorar Aprovações** e **Autopilot**, o agente pode apagar arquivos, instalar pacotes ou rodar qualquer comando sem perguntar. Use-os só em projetos com backup ou controle de versão (git), e de preferência com a **Área restrita para terminal** ligada.

## Área restrita para terminal

A chave **Área restrita para terminal**, no mesmo seletor, faz os comandos de terminal rodarem num ambiente isolado, com acesso limitado ao sistema e à rede. A configuração correspondente é `chat.agent.sandbox.enabled` (no Windows, `chat.agent.sandbox.enabledWindows`).

## Como aprovar uma ação

No modo **Aprovações Padrão**, quando o agente precisa da sua permissão, o chat mostra a ação (por exemplo, o comando de terminal completo) com os botões para **permitir** ou **recusar**. O agente explica em uma linha por que precisa rodar cada comando. Nada acontece até você responder.

Uma ferramenta também pode ser liberada por mais tempo (por exemplo, **Permitir nesta Sessão**), para o agente não perguntar de novo por ela.

## Agentes externos (Claude Code, Codex CLI, Antigravity CLI, OpenCode, Grok CLI)

Os agentes externos rodam no chat pelo Agent Client Protocol (ACP) e têm os próprios modos de permissão, escolhidos no seletor de modo da aba de cada agente. A ponte da Nova IDE aprova sozinha o que o modo do agente permite. **Comandos de terminal sempre pedem confirmação**, e o controle da interface da IDE (abrir arquivos, mostrar diffs) não pede.

Para os modos do Claude Code, veja a [documentação de modos de permissão do Claude Code](https://code.claude.com/docs/en/permission-modes#available-modes).

## Configurações relacionadas

| Configuração | Para que serve |
|---|---|
| `chat.tools.global.autoApprove` | Aprova automaticamente todas as ferramentas, em todas as abas. Prefira escolher o modo em cada aba. |
| `chat.tools.edits.autoApprove` | Quais edições de arquivo são aprovadas sem perguntar. |
| `chat.tools.urls.autoApprove` | Quais endereços web o agente pode buscar sem perguntar. |
| `chat.tools.terminal.enableAutoApprove` | Aprovação automática de comandos de terminal considerados seguros. **Desligada por padrão na Nova IDE**: o terminal sempre pergunta. |

Para mudar, abra **Arquivo → Preferências → Configurações** e procure pelo nome da configuração.

---

[Voltar ao README](../README.md)
