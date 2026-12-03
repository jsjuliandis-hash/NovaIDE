/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  Attachments inside the chat input text (plan of 2026-12-03, phase 1). A file, folder, symbol,
 *  code selection or browser element added to the chat (the "+" button, drag and drop, "Add File
 *  to Chat", "Add Element to Chat", ...) is inserted at the cursor as a reference to the attachment,
 *  with its file icon and short name, instead of a pill above the text. The agent receives the
 *  same attachment as before plus `#file:name` in the place where the user put it. Deleting the
 *  reference (Backspace removes it whole) removes the attachment. Images keep their thumbnail.
 *  `nova.chat.inlineAttachments: false` brings the upstream pills back.
 *-------------------------------------------------------------------------------------------*/

import './media/novaInlineAttachments.css';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IEditorDecorationsCollection } from '../../../../../editor/common/editorCommon.js';
import { IModelDeltaDecoration } from '../../../../../editor/common/model.js';
import { SymbolKinds } from '../../../../../editor/common/languages.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IChatRequestVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { IDynamicVariable, toAttachedContextDynamicVariable } from '../../common/attachments/chatVariables.js';
import { novaInlineInsertion, novaInlineLabel, novaIsInlineCandidate, NovaInlineAttachmentsSettingId } from '../../common/attachments/novaInlineReferences.js';
import { ChatAgentLocation } from '../../common/constants.js';
import { IChatWidget } from '../chat.js';
import { ChatWidget, IChatWidgetContrib } from '../widget/chatWidget.js';
import { ChatDynamicVariableModel } from './chatDynamicVariables.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chatSidebar',
	properties: {
		[NovaInlineAttachmentsSettingId]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			markdownDescription: localize('nova.chat.inlineAttachments', "Files, folders, symbols, code selections and browser elements added to the chat go into the input text at the cursor, with their icon and name, so you can say which one each sentence is about. Images keep their thumbnail above the text. Turn off to show every attachment as a pill above the text."),
		}
	}
});

const iconDecorationDescription = 'nova-inline-attachment-icon';
/** Folders show the folder codicon: the default file icon theme (Seti) has no folder icons. */
const folderIconClasses = ThemeIcon.asClassNameArray(Codicon.folder);

/** The resource of a file or folder attachment value (`URI` or `Location`). */
function resourceOf(value: unknown): URI | undefined {
	if (URI.isUri(value)) {
		return value;
	}
	const uri = typeof value === 'object' && value !== null ? (value as { uri?: unknown }).uri : undefined;
	return URI.isUri(uri) ? uri : undefined;
}

export class NovaInlineAttachments extends Disposable implements IChatWidgetContrib {
	static readonly ID = 'novaInlineAttachments';

	get id(): string {
		return NovaInlineAttachments.ID;
	}

	private readonly inputBinding = this._register(new MutableDisposable<DisposableStore>());
	private icons: IEditorDecorationsCollection | undefined;
	private shownIds = '';

	constructor(
		private readonly widget: IChatWidget,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
	) {
		super();
		// The widget lists its contribs only after creating all of them: bind on the next turn.
		this._register(disposableTimeout(() => this.bindInput(), 0));
		this._register(widget.onDidChangeActiveInputEditor(() => this.bindInput()));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(NovaInlineAttachmentsSettingId)) {
				this.refresh(true);
			}
		}));
	}

	private get enabled(): boolean {
		return this.configurationService.getValue<boolean>(NovaInlineAttachmentsSettingId) !== false;
	}

	private get variableModel(): ChatDynamicVariableModel | undefined {
		return this.widget.getContrib<ChatDynamicVariableModel>(ChatDynamicVariableModel.ID);
	}

	private bindInput(): void {
		const attachmentModel = this.widget.input?.attachmentModel;
		const variableModel = this.variableModel;
		if (!attachmentModel || !variableModel || this.widget.location !== ChatAgentLocation.Chat) {
			this.inputBinding.clear();
			return;
		}
		const store = new DisposableStore();
		const editor = this.widget.inputEditor;
		// The file icon theme draws icons under `.show-file-icons`; the editor resets its own classes, its container keeps them.
		editor.getContainerDomNode().classList.add('show-file-icons');
		const icons = editor.createDecorationsCollection();
		this.icons = icons;
		store.add({ dispose: () => icons.clear() });
		store.add(attachmentModel.novaSetInlineInserter(entries => this.insert(entries)));
		store.add(variableModel.onDidChangeReferences(() => this.refresh(false)));
		store.add(variableModel.novaOnDidRemoveReferencesByEdit(removed => this.deleteAttachmentsOf(removed)));
		store.add(attachmentModel.onDidChange(() => this.refresh(false)));
		this.inputBinding.value = store;
		this.refresh(true);
	}

	/** Inserts the inline candidates at the cursor and returns the entries that stay pills. */
	private insert(entries: IChatRequestVariableEntry[]): IChatRequestVariableEntry[] {
		const editor = this.widget.inputEditor;
		const model = editor.getModel();
		const variableModel = this.variableModel;
		const attachmentModel = this.widget.input.attachmentModel;
		if (!this.enabled || !model || !variableModel || !this.widget.supportsFileReferences) {
			return entries;
		}
		const pills: IChatRequestVariableEntry[] = [];
		for (const entry of entries) {
			if (!novaIsInlineCandidate(entry)) {
				pills.push(entry);
				continue;
			}
			const label = novaInlineLabel(entry);
			const position = editor.getPosition() ?? model.getFullModelRange().getEndPosition();
			const insertion = novaInlineInsertion(model.getLineContent(position.lineNumber), position.column, label.text);
			if (!editor.executeEdits('novaInlineAttachment', [{ range: Range.fromPositions(position), text: insertion.text }])) {
				pills.push(entry);
				continue;
			}
			// The attachment goes in first: the reference points at it by id.
			attachmentModel.novaWithoutInline(() => attachmentModel.addContext(entry));
			const start = position.column + insertion.referenceOffset;
			const reference: IDynamicVariable = {
				...toAttachedContextDynamicVariable(entry, new Range(position.lineNumber, start, position.lineNumber, start + label.text.length)),
				promptText: label.promptText,
			};
			variableModel.addReference(reference);
			editor.setPosition({ lineNumber: position.lineNumber, column: position.column + insertion.text.length });
		}
		return pills;
	}

	/** The user deleted references: their attachments go too, unless another reference still points at them. */
	private deleteAttachmentsOf(removed: readonly IDynamicVariable[]): void {
		const attachmentModel = this.widget.input?.attachmentModel;
		const remaining = new Set((this.variableModel?.variables ?? []).filter(variable => variable.isAttachmentReference).map(variable => variable.id));
		const ids = removed
			.filter(variable => variable.isAttachmentReference && !remaining.has(variable.id))
			.map(variable => attachmentModel?.attachments.find(attachment => attachment.id === variable.id))
			.filter((attachment): attachment is IChatRequestVariableEntry => !!attachment && novaIsInlineCandidate(attachment))
			.map(attachment => attachment.id);
		if (ids.length) {
			attachmentModel.delete(...ids);
		}
	}

	/** Pills follow the references (re-rendered only when the set changes) and every reference gets its icon. */
	private refresh(force: boolean): void {
		const variables = this.variableModel?.variables ?? [];
		const shownIds = this.enabled ? variables.filter(variable => variable.isAttachmentReference).map(variable => variable.id).sort().join('\n') : '';
		if (force || shownIds !== this.shownIds) {
			this.shownIds = shownIds;
			this.widget.input?.renderAttachedContext();
		}
		this.icons?.set(this.enabled ? this.iconDecorations(variables) : []);
	}

	private iconDecorations(variables: readonly IDynamicVariable[]): IModelDeltaDecoration[] {
		const attachments = this.widget.input?.attachmentModel.attachments ?? [];
		const decorations: IModelDeltaDecoration[] = [];
		for (const variable of variables) {
			const classes = this.iconClasses(variable, attachments);
			if (!classes) {
				continue;
			}
			decorations.push({
				range: new Range(variable.range.startLineNumber, variable.range.startColumn, variable.range.startLineNumber, variable.range.startColumn),
				options: {
					description: iconDecorationDescription,
					showIfCollapsed: true,
					before: { content: '​', inlineClassName: ['nova-inline-attachment-icon', ...classes].join(' ') },
				}
			});
		}
		return decorations;
	}

	private iconClasses(variable: IDynamicVariable, attachments: readonly IChatRequestVariableEntry[]): string[] | undefined {
		if (!variable.isAttachmentReference) {
			// a reference the user typed (`#file:`, `#folder:`)
			const resource = resourceOf(variable.data);
			if (variable.isDirectory) {
				return folderIconClasses;
			}
			return resource && variable.isFile ? getIconClasses(this.modelService, this.languageService, resource, FileKind.FILE) : undefined;
		}
		const attachment = attachments.find(candidate => candidate.id === variable.id);
		if (!attachment || !novaIsInlineCandidate(attachment)) {
			return undefined;
		}
		switch (attachment.kind) {
			case 'directory':
				return folderIconClasses;
			case 'file': {
				const resource = resourceOf(attachment.value);
				return resource ? getIconClasses(this.modelService, this.languageService, resource, FileKind.FILE) : undefined;
			}
			case 'symbol':
				return ThemeIcon.asClassNameArray(SymbolKinds.toIcon(attachment.symbolKind));
			default:
				return ThemeIcon.asClassNameArray(attachment.icon ?? Codicon.layout);
		}
	}
}

ChatWidget.CONTRIBS.push(NovaInlineAttachments);
