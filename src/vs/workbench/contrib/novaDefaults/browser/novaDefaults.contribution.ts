/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: defaults for the viewer extensions that ship with the Nova (product.json,
 *  builtInExtensions): vscode-pdf, Video Preview Enhanced and Office Viewer. The Office Viewer
 *  claims PDFs, pictures, audio and videos too, and by default takes over every file that opens
 *  in the text editor ("officeViewer.openAllFiles"): in an IDE the code must stay in the text
 *  editor, and each kind of file opens in its own viewer without asking which one to use.
 *  Video Preview Enhanced opens its setup walkthrough on the first start (FFmpeg, remote servers,
 *  links for AI tools); the Nova installer already offers FFmpeg, and the extension finds it on the
 *  PATH (without it, it asks once, when the first video opens). Walkthroughs do not open by
 *  themselves when an extension is installed; they stay under Welcome > Walkthroughs.
 *  The user can change all of these in the settings.
 *-------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		'officeViewer.openAllFiles': false,
		'workbench.welcomePage.walkthroughs.openOnInstall': false,
		'workbench.editorAssociations': {
			'*.pdf': 'pdf.preview',
			'*.{jpg,jpe,jpeg,png,bmp,gif,ico,webp,avif}': 'imagePreview.previewEditor',
			'*.{mp3,wav,ogg,oga}': 'vscode.audioPreview',
			'*.{mp4,webm}': 'videoPreviewEnhanced.playerOptional',
			'*.{avi,mkv,mov,wmv,flv,m4v,ogv,mpg,mpeg}': 'videoPreviewEnhanced.player',
		},
	},
	source: 'novaDefaults'
}]);
