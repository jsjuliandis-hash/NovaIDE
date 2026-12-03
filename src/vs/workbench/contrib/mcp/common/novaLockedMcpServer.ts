/*---------------------------------------------------------------------------------------------
 *  Nova IDE — the "Nova IDE" MCP server (integrated browser and IDE tools, from the
 *  nova-browser-bridge extension) stays on: the agents of the Chat rely on it, so the
 *  Customizations editor and the MCP views cannot disable it. Its id is the one the extension
 *  host gives to `registerMcpServerDefinitionProvider` servers: `<extension id>/<label>`.
 *-------------------------------------------------------------------------------------------*/

const NOVA_LOCKED_MCP_SERVER_ID = 'nova-ide.nova-browser-bridge/nova ide';

/** Whether the MCP server definition id is the Nova IDE server, which can never be disabled. */
export function isNovaLockedMcpServer(definitionId: string | undefined): boolean {
	return definitionId?.toLowerCase() === NOVA_LOCKED_MCP_SERVER_ID;
}
