/*---------------------------------------------------------------------------------------------
 *  Nova IDE
 *  06/12/2026: the PDF, video and Office viewers ship inside the Nova (product.json,
 *  builtInExtensions, downloaded from Open VSX with a fixed sha256). The Office Viewer must not
 *  take over the code files and each kind of file has its own viewer (novaDefaults.contribution.ts).
 *  06/12/2026: Image Viewer (vscode-infra.image-viewer) too; it ships sharp, so Open VSX publishes one
 *  package per platform: product.json pins each target's sha256 and the build asks Open VSX for
 *  the build's target (builtInExtensions.ts, fromMarketplace with targetPlatform).
 *  FFmpeg, which speeds up the video viewer, is offered as optional on the installer page and in
 *  requirements.txt with the same winget package.
 *-------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');
const read = (...parts: string[]) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('the viewer extensions ship inside the Nova with a fixed version and sha256', () => {
	const product = JSON.parse(read('product.json'));
	const bundled = product.builtInExtensions
		.filter((extension: { name: string }) => ['tomoki1207.pdf', 'gordon-vidal.video-preview-enhanced', 'ardilkarasungur.office-viewer-antigravity', 'vscode-infra.image-viewer'].includes(extension.name))
		.map((extension: { name: string; version: string; sha256: string; metadata: { id: string } }) => ({ name: extension.name, pinned: /^\d+\.\d+\.\d+$/.test(extension.version) && /^[0-9a-f]{64}$/.test(extension.sha256) && !!extension.metadata.id }));
	assert.deepEqual(bundled, [
		{ name: 'tomoki1207.pdf', pinned: true },
		{ name: 'gordon-vidal.video-preview-enhanced', pinned: true },
		{ name: 'ardilkarasungur.office-viewer-antigravity', pinned: true },
		{ name: 'vscode-infra.image-viewer', pinned: true },
	]);
	assert.match(product.extensionsGallery.serviceUrl, /open-vsx\.org/);
});

test('Image Viewer is pinned per platform and the build downloads the target package from the gallery', () => {
	const product = JSON.parse(read('product.json'));
	const imageViewer = product.builtInExtensions.find((extension: { name: string }) => extension.name === 'vscode-infra.image-viewer');
	assert.deepEqual(Object.keys(imageViewer.platformSpecific).filter(target => /^[0-9a-f]{64}$/.test(imageViewer.platformSpecific[target])), ['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64']);
	assert.deepEqual(imageViewer.platforms, ['win32', 'darwin']);
	assert.match(read('build', 'lib', 'builtInExtensions.ts'), /extension\.platformSpecific && productjson\.extensionsGallery\?\.serviceUrl[\s\S]*?ext\.fromMarketplace\(productjson\.extensionsGallery\.serviceUrl, \{ \.\.\.extension, sha256: asset\.sha256 \}, asset\.target\)/);
	assert.match(read('build', 'lib', 'extensions.ts'), /vspackage\$\{targetPlatform \? `\?targetPlatform=\$\{targetPlatform\}` : ''\}/);
	assert.match(read('src', 'vs', 'workbench', 'contrib', 'novaDefaults', 'browser', 'novaDefaults.contribution.ts'), /'\*\.\{jpg,jpeg,png,bmp,gif,ico,webp,avif,apng,tif,tiff\}': 'vscode-infra\.imageViewer'/);
});

test('the Office Viewer does not take over the code files and PDFs open in vscode-pdf', () => {
	const defaults = read('src', 'vs', 'workbench', 'contrib', 'novaDefaults', 'browser', 'novaDefaults.contribution.ts');
	assert.match(defaults, /'officeViewer\.openAllFiles': false/);
	// 06/12/2026: Video Preview Enhanced opened its setup walkthrough on the first start of the Nova
	assert.match(defaults, /'workbench\.welcomePage\.walkthroughs\.openOnInstall': false/);
	assert.match(defaults, /'\*\.pdf': 'pdf\.preview'/);
	assert.match(read('src', 'vs', 'workbench', 'workbench.common.main.ts'), /import '\.\/contrib\/novaDefaults\/browser\/novaDefaults\.contribution\.js';/);
});

test('FFmpeg is optional, with the same winget package in the installer and in requirements.txt', () => {
	const line = read('requirements.txt').split(/\r?\n/).find(text => text.startsWith('opcional | FFmpeg'));
	assert.ok(line, 'FFmpeg not found in requirements.txt');
	const packageId = line.split('|')[4].trim();
	const iss = read('build', 'win32', 'code.iss');
	const index = iss.match(/NovaDepExes\[(?<index>\d)\] := 'ffmpeg';/)?.groups?.index;
	assert.ok(index, 'FFmpeg not found on the installer page');
	assert.match(iss, new RegExp(`NovaDepIds\\[${index}\\] := '${packageId.replace(/\./g, '\\.')}';`));
	assert.match(iss, new RegExp(`NovaDepOptional\\[${index}\\] := True;`));
});
