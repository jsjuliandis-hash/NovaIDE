/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: defaults for the viewer extensions that ship with the Nova (product.json,
 *  builtInExtensions): vscode-pdf, Video Preview Enhanced and Office Viewer. The Office Viewer
 *  claims PDFs, pictures, audio and videos too, and by default takes over every file that opens
 *  in the text editor ("officeViewer.openAllFiles"): in an IDE the code must stay in the text
 *  editor, and each kind of file opens in its own viewer without asking which one to use.
 *  The user can change all of these in the settings.
 *-------------------------------------------------------------------------------------------*/

import { Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		'officeViewer.openAllFiles': false,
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
