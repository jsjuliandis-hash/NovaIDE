/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Iterable } from '../../../../../../base/common/iterator.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction } from '../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IAgentSdkSetupService } from '../../../../../services/agentHost/browser/agentSdkSetupService.js';
import { ICodexAccountService } from '../../../../../services/agentHost/browser/codexAccountService.js';
import { IChatSessionsService } from '../../../common/chatSessionsService.js';
import { ILanguageModelsService } from '../../../common/languageModels.js';
import { ACTION_ID_NEW_CHAT } from '../../actions/chatActions.js';
import { AgentSessionProviders, AgentSessionTarget, getAgentCanContinueIn, getAgentSessionProvider, isAgentHostTarget, isFirstPartyAgentSessionProvider } from '../../agentSessions/agentSessions.js';
import { ISessionTypePickerDelegate } from '../../chat.js';
import { IChatInputPickerOptions } from './chatInputPickerActionItem.js';
import { ISessionTypeItem, SessionTypePickerActionItem } from './sessionTargetPickerActionItem.js';
import { IGitService } from '../../../../git/common/gitService.js';

/** NOVA: opens a chat tab for a provider (chatViewTabs.ts). */
const NOVA_OPEN_TAB_COMMAND = 'workbench.action.chat.nova.openTab';
/** NOVA: marks a "Continue In" entry in `_run`. */
const NOVA_CONTINUE_MARKER = 'nova.continueIn';

/**
 * Action view item for delegating to a remote session (Background or Cloud).
 * This picker allows switching to remote execution providers when the session is not empty.
 */
export class DelegationSessionPickerActionItem extends SessionTypePickerActionItem {

	constructor(
		action: MenuItemAction,
		chatSessionPosition: 'sidebar' | 'editor',
		delegate: ISessionTypePickerDelegate,
		pickerOptions: IChatInputPickerOptions,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatSessionsService chatSessionsService: IChatSessionsService,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IChatEntitlementService chatEntitlementService: IChatEntitlementService,
		@ILanguageModelsService languageModelsService: ILanguageModelsService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentHostEnablementService agentHostEnablementService: IAgentHostEnablementService,
		@IAgentSdkSetupService agentSdkSetupService: IAgentSdkSetupService,
		@ICodexAccountService codexAccountService: ICodexAccountService,
		@IGitService private readonly gitService: IGitService,
	) {
		super(action, chatSessionPosition, delegate, pickerOptions, actionWidgetService, keybindingService, contextKeyService, chatSessionsService, commandService, openerService, telemetryService, chatEntitlementService, languageModelsService, configurationService, storageService, workspaceContextService, agentHostEnablementService, agentSdkSetupService, codexAccountService);
	}

	protected override _run(sessionTypeItem: ISessionTypeItem): void {
		// NOVA: "Continue In" entries (see _getAdditionalActions) carry the conversation to the new tab
		if (sessionTypeItem.commandId === NOVA_CONTINUE_MARKER) {
			this.commandService.executeCommand(NOVA_OPEN_TAB_COMMAND, { provider: sessionTypeItem.type, continueConversation: true });
			return;
		}
		// NOVA: a provider that cannot take over this conversation opens in a new chat tab, and this one stays as it is
		if (this.novaOpensInNewTab(sessionTypeItem.type)) {
			this.commandService.executeCommand(NOVA_OPEN_TAB_COMMAND, { provider: sessionTypeItem.type });
			return;
		}
		if (this.delegate.setPendingDelegationTarget) {
			this.delegate.setPendingDelegationTarget(sessionTypeItem.type);
		}
		if (this.element) {
			this.renderLabel(this.element);
		}
	}

	protected override _getSelectedSessionType(): AgentSessionTarget | undefined {
		const delegationTarget = this.delegate.getPendingDelegationTarget ? this.delegate.getPendingDelegationTarget() : undefined;
		if (delegationTarget) {
			return delegationTarget;
		}
		return this.delegate.getActiveSessionProvider();
	}

	protected override getTooltip(): string {
		const activeProvider = this.delegate.getActiveSessionProvider();
		if (activeProvider !== undefined && isAgentHostTarget(activeProvider)) {
			return '';
		}
		return super.getTooltip();
	}

	protected override _isSessionTypeEnabled(type: AgentSessionTarget): boolean {
		// NOVA: the other providers stay available; they open in a new chat tab (see _run)
		if (this.novaOpensInNewTab(type)) {
			return super.novaIsProviderRegistered(type);
		}
		return this.upstreamIsSessionTypeEnabled(type);
	}

	/**
	 * NOVA: outside the Agents window, a provider other than the active one that cannot take this
	 * conversation over (upstream "Continue In") is offered as a new chat tab instead of greyed out.
	 */
	private novaOpensInNewTab(type: AgentSessionTarget): boolean {
		return !this._isSessionsWindow && this.delegate.getActiveSessionProvider() !== type && !this.upstreamIsSessionTypeEnabled(type);
	}

	private upstreamIsSessionTypeEnabled(type: AgentSessionTarget): boolean {
		const allContributions = this.chatSessionsService.getAllChatSessionContributions();
		const contribution = allContributions.find(contribution => getAgentSessionProvider(contribution.type) === type || contribution.type === type);

		const activeProvider = this.delegate.getActiveSessionProvider();
		if (!this._isSessionsWindow && activeProvider !== AgentSessionProviders.Local) {
			return false;
		}
		if (this._isSessionsWindow && activeProvider !== AgentSessionProviders.Background) {
			return false;
		}

		// In the sessions window, cloud delegation requires a git repository
		if (this._isSessionsWindow && type === AgentSessionProviders.Cloud && !this._hasGitRepository()) {
			return false;
		}

		if (contribution && !contribution.canDelegate && activeProvider !== type /* Allow switching back to active type */) {
			return false;
		}

		return this._getSelectedSessionType() !== type; // Always allow switching back to active session
	}

	private _hasGitRepository(): boolean {
		if (this.delegate.hasGitRepository) {
			return this.delegate.hasGitRepository();
		}
		return !Iterable.isEmpty(this.gitService.repositories);
	}

	protected override _isVisible(type: AgentSessionTarget): boolean {
		// NOVA: every provider of the new-session picker is listed (the ones that cannot continue this conversation open in a new tab)
		if (!this._isSessionsWindow) {
			return super._isVisible(type);
		}
		// In the sessions window, never offer the plain Local (in-place) target;
		// agent host and remote targets remain available via getAgentCanContinueIn.
		if (this._isSessionsWindow && type === AgentSessionProviders.Local) {
			return false;
		}

		if (this.delegate.getActiveSessionProvider() === type) {
			return true; // Always show active session type
		}
		if (this._isSessionsWindow && type === AgentSessionProviders.Background && this.chatSessionsService.getChatSessionContribution(AgentSessionProviders.AgentHostCopilot)) {
			return false;
		}

		// Apply the same visibility guards as the new-session picker.
		if (!super._isVisible(type)) {
			return false;
		}

		return getAgentCanContinueIn(type);
	}

	protected override _getSessionCategory(sessionTypeItem: ISessionTypeItem) {
		// NOVA: the current provider and the ones that open in a new tab go under "Open in New Tab"
		if (!this._isSessionsWindow && (sessionTypeItem.type === this.delegate.getActiveSessionProvider() || this.novaOpensInNewTab(sessionTypeItem.type))) {
			return { label: localize('nova.chat.openInNewTab', "Open in New Tab"), order: 1, showHeader: true };
		}
		if (isFirstPartyAgentSessionProvider(sessionTypeItem.type)) {
			return { label: localize('continueIn', "Continue In"), order: 1, showHeader: true };
		}
		return { label: localize('continueInThirdParty', "Continue In (Third Party)"), order: 2, showHeader: false };
	}

	protected override _getSessionDescription(sessionTypeItem: ISessionTypeItem): string | undefined {
		return undefined;
	}

	protected override _getLearnMore(): IAction {
		const learnMoreUrl = 'https://aka.ms/vscode-agent-handoff';
		return {
			id: 'workbench.action.chat.agentOverview.learnMoreHandOff',
			label: localize('chat.learnMoreAgentHandOff', "Learn about agent handoff..."),
			tooltip: learnMoreUrl,
			class: undefined,
			enabled: true,
			run: async () => {
				await this.openerService.open(URI.parse(learnMoreUrl));
			}
		};
	}

	protected override _getAdditionalActions(): IActionWidgetDropdownAction[] {
		if (this._isSessionsWindow) {
			return [];
		}
		return [...this.upstreamAdditionalActions(), ...this.novaContinueInActions()];
	}

	/**
	 * NOVA: "Continue In": each provider that opens in a new tab is also offered with the conversation, which goes into
	 * the new tab's input as an attachment and is sent with the next message (the agent keeps it from then on).
	 */
	private novaContinueInActions(): IActionWidgetDropdownAction[] {
		const category = { label: localize('nova.chat.continueIn', "Continue In (With the Conversation)"), order: 0.5, showHeader: true };
		return this.novaSessionTypeItems().filter(item => this.novaOpensInNewTab(item.type)).map(item => ({
			id: `nova.continueIn.${item.type}`,
			class: undefined,
			label: item.label,
			tooltip: '',
			hover: { content: localize('nova.chat.continueIn.hover', "Opens {0} in a new tab with this conversation attached. It goes with your next message.", item.label) },
			checked: false,
			icon: this._getSessionIcon(item),
			enabled: super.novaIsProviderRegistered(item.type),
			category,
			run: async () => this._run({ ...item, commandId: NOVA_CONTINUE_MARKER }),
		}));
	}

	private upstreamAdditionalActions(): IActionWidgetDropdownAction[] {
		return [{
			id: 'newChatSession',
			class: undefined,
			label: localize('chat.newChatSession', "New Chat Session"),
			tooltip: '',
			hover: { content: '' },
			checked: false,
			icon: Codicon.plus,
			enabled: true,
			category: { label: localize('chat.newChatSession.category', "New Chat Session"), order: 0, showHeader: false },
			description: this.keybindingService.lookupKeybinding(ACTION_ID_NEW_CHAT)?.getLabel() || undefined,
			run: async () => {
				this.commandService.executeCommand(ACTION_ID_NEW_CHAT, this.chatSessionPosition);
			},
		}];
	}
}
