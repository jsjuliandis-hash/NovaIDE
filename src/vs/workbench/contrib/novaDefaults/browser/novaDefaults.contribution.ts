/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: defaults for the viewer extensions that ship with the Nova (product.json,
 *  builtInExtensions): vscode-pdf, Video Preview Enhanced, Office Viewer and Image Viewer. The Office Viewer
 *  claims PDFs, pictures, audio and videos too, and by default takes over every file that opens
 *  in the text editor ("officeViewer.openAllFiles"): in an IDE the code must stay in the text
 *  editor, and each kind of file opens in its own viewer without asking which one to use.
 *  Video Preview Enhanced opens its setup walkthrough on the first start (FFmpeg, remote servers,
 *  links for AI tools); the Nova installer already offers FFmpeg, and the extension finds it on the
 *  PATH (without it, it asks once, when the first video opens). Walkthroughs do not open by
 *  themselves when an extension is installed; they stay under Welcome > Walkthroughs.
 *  Pictures open in Image Viewer (vscode-infra.image-viewer: zoom, rotation, gallery of the folder);
 *  SVG stays in the text editor (it is code) and .jpe, which Image Viewer does not claim, in the
 *  image preview of the IDE.
 *  Markdown files open in the built-in Markdown Editor (markdown-language-features,
 *  "vscode.markdown.editor"), which renders the text and lets it be edited in place; the plain text
 *  editor stays one click away ("Reopen Editor With..."). Diffs of Markdown keep the text diff.
 *  Office Viewer pages (Word, Excel, PowerPoint) use the light page theme, whatever the color theme
 *  of the IDE, so documents look as they print ("officeViewer.view.pageTheme").
 *  The user can change all of these in the settings.
 *-------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		'officeViewer.openAllFiles': false,
		'officeViewer.view.pageTheme': 'light',
		'workbench.welcomePage.walkthroughs.openOnInstall': false,
		'workbench.editorAssociations': {
			'*.{md,mkd,mkdn,mdwn,mdown,markdown,markdn,mdtxt,mdtext}': 'vscode.markdown.editor',
			'*.pdf': 'pdf.preview',
			'*.{jpg,jpeg,png,bmp,gif,ico,webp,avif,apng,tif,tiff}': 'vscode-infra.imageViewer',
			'*.jpe': 'imagePreview.previewEditor',
			'*.{mp3,wav,ogg,oga}': 'vscode.audioPreview',
			'*.{mp4,webm}': 'videoPreviewEnhanced.playerOptional',
			'*.{avi,mkv,mov,wmv,flv,m4v,ogv,mpg,mpeg}': 'videoPreviewEnhanced.player',
		},
	},
	source: 'novaDefaults'
}]);
