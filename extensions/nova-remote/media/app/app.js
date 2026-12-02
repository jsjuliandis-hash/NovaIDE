/* Nova Remota — the phone/notebook panel of the Nova IDE running on the PC.
 * Plain browser JavaScript, no build step. Talks to the nova-remote extension:
 * JSON over /api for actions, one WebSocket (/ws) for everything live. */
(() => {
	'use strict';

	const $ = id => document.getElementById(id);
	const el = (tag, cls, text) => {
		const e = document.createElement(tag);
		if (cls) { e.className = cls; }
		if (text !== undefined) { e.textContent = text; }
		return e;
	};

	const state = {
		view: 'chat',
		ws: undefined,
		retry: 0,
		connected: false,
		terminalInput: true,
		// chat
		tabs: [],
		desktopActive: -1,
		tab: undefined,
		chat: new Map(), // tab id -> { order: [], messages: Map, running, needsInput }
		awaitingNewTab: false,
		// permissions
		perms: [],
		seenPerms: new Set(),
		// files
		roots: [],
		root: undefined,
		dir: undefined,
		viewer: undefined,
		// terminal
		terminals: [],
		term: undefined,
		xterm: undefined,
		fit: undefined,
		termCols: 80,
		// browser
		pages: [],
		page: undefined,
		frame: { width: 0, height: 0 },
	};

	// #region Basics

	function toast(message, ms = 2600) {
		const t = $('toast');
		t.textContent = message;
		t.hidden = false;
		clearTimeout(toast.timer);
		toast.timer = setTimeout(() => { t.hidden = true; }, ms);
	}

	async function api(path, body) {
		const res = await fetch(path, body === undefined ? { credentials: 'same-origin' } : {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		});
		if (res.status === 401 && path !== '/api/pair') {
			showPair();
		}
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			throw new Error(data.error || `Erro ${res.status}`);
		}
		return data;
	}

	function send(message) {
		if (state.ws && state.ws.readyState === WebSocket.OPEN) {
			state.ws.send(JSON.stringify(message));
		}
	}

	function fmtTime(ts) {
		return ts ? new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
	}

	function fmtSize(n) {
		if (n === undefined) { return ''; }
		if (n < 1024) { return `${n} B`; }
		if (n < 1024 * 1024) { return `${(n / 1024).toFixed(1)} KB`; }
		return `${(n / 1024 / 1024).toFixed(1)} MB`;
	}

	// #endregion

	// #region Boot and pairing

	async function boot() {
		try {
			const session = await api('/api/session');
			if (session.paired) {
				showApp(session);
			} else {
				showPair();
			}
		} catch {
			showPair();
			$('pair-error').textContent = 'Não consegui falar com o PC. Ele está ligado e com a Nova Remota ativa?';
		}
	}

	function showPair() {
		$('app').hidden = true;
		$('pair').hidden = false;
		if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = undefined; }
		if (!$('pair-name').value) {
			$('pair-name').value = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Celular Android' : 'Notebook';
		}
	}

	$('pair-code').addEventListener('input', e => {
		const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
		e.target.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
	});

	$('pair-form').addEventListener('submit', async e => {
		e.preventDefault();
		$('pair-error').textContent = '';
		try {
			await api('/api/pair', { code: $('pair-code').value, name: $('pair-name').value });
			$('pair-code').value = '';
			await boot();
		} catch (error) {
			$('pair-error').textContent = error.message === 'Wrong or expired code.' ? 'Código errado ou vencido. Gere outro no PC.' : error.message;
		}
	});

	function showApp(session) {
		$('pair').hidden = true;
		$('app').hidden = false;
		$('workspace').textContent = session.workspace || 'Nova IDE';
		$('menu-device').textContent = `Este aparelho: ${session.device}`;
		connect();
	}

	// #endregion

	// #region WebSocket

	function connect() {
		if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
			return;
		}
		const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
		state.ws = ws;
		ws.onopen = () => {
			state.retry = 0;
			setConnected(true);
			if (state.tab !== undefined) { send({ t: 'chat.open', tab: state.tab }); }
			if (state.term !== undefined) { send({ t: 'term.open', id: state.term }); }
			if (state.view === 'browser' && state.page) { openScreencast(); }
		};
		ws.onmessage = e => {
			try {
				handle(JSON.parse(e.data));
			} catch (error) {
				console.error(error);
			}
		};
		ws.onclose = e => {
			setConnected(false);
			if (state.ws !== ws) { return; }
			state.ws = undefined;
			if (e.code === 4001) {
				showPair();
				return;
			}
			const delay = Math.min(10000, 800 * 2 ** state.retry++);
			setTimeout(() => {
				if (!document.hidden) {
					// a failed upgrade may mean the device was unpaired
					api('/api/session').then(s => s.paired ? connect() : showPair()).catch(() => connect());
				}
			}, delay);
		};
	}

	function setConnected(on) {
		state.connected = on;
		$('conn').classList.toggle('on', on);
		$('conn').title = on ? 'Conectado ao PC' : 'Sem conexão: tentando de novo…';
	}

	document.addEventListener('visibilitychange', () => {
		if (document.hidden) {
			send({ t: 'browser.close' });
		} else if (!$('app').hidden) {
			if (!state.ws) {
				connect();
			} else if (state.view === 'browser' && state.page) {
				openScreencast();
			}
		}
	});

	function handle(msg) {
		switch (msg.t) {
			case 'hello':
				if (msg.workspace) { $('workspace').textContent = msg.workspace; }
				state.terminalInput = msg.terminalInput;
				break;
			case 'tabs': onTabs(msg); break;
			case 'chat': onChat(msg); break;
			case 'permissions': onPermissions(msg.list); break;
			case 'terminals': onTerminals(msg.list); break;
			case 'term.reset': onTermReset(msg); break;
			case 'term.data': if (msg.id === state.term && state.xterm) { state.xterm.write(msg.data); } break;
			case 'pages': onPages(msg.list); break;
			case 'frame': onFrame(msg); break;
			case 'error': toast(msg.message, 4000); break;
		}
	}

	// #endregion

	// #region Views

	document.querySelectorAll('.bottombar button').forEach(button => {
		button.addEventListener('click', () => showView(button.dataset.view));
	});

	function showView(view) {
		if (state.view === 'browser' && view !== 'browser') {
			send({ t: 'browser.close' });
		}
		state.view = view;
		document.querySelectorAll('.bottombar button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
		for (const name of ['chat', 'files', 'term', 'browser']) {
			$(`view-${name}`).hidden = name !== view;
		}
		if (view === 'files' && !state.dir) { loadRoots(); }
		if (view === 'term') { ensureXterm(); fitTerminal(); }
		if (view === 'browser' && state.page) { openScreencast(); }
		if (view === 'chat') { scrollChat(true); }
	}

	// #endregion

	// #region Chat

	function onTabs(msg) {
		state.tabs = msg.tabs || [];
		state.desktopActive = msg.active;
		const ids = state.tabs.map(t => t.id);
		let selected = state.tab;
		if (state.awaitingNewTab && ids.length) {
			state.awaitingNewTab = false;
			selected = Math.max(...ids);
		}
		if (selected === undefined || !ids.includes(selected)) {
			selected = ids.includes(msg.active) ? msg.active : ids[0];
		}
		renderTabs();
		if (selected !== state.tab) {
			selectTab(selected);
		} else {
			updateComposer();
		}
	}

	function renderTabs() {
		const bar = $('chat-tabs');
		bar.replaceChildren();
		for (const tab of state.tabs) {
			const chip = el('button', `chip${tab.id === state.tab ? ' active' : ''}`);
			const dot = el('span', `dot${tab.needsInput ? ' waiting' : tab.running ? ' running' : tab.unseen ? ' unseen' : ''}`);
			chip.append(dot, el('span', 'label', tab.label));
			chip.title = [tab.agent, tab.model].filter(Boolean).join(' · ');
			chip.addEventListener('click', () => selectTab(tab.id));
			bar.append(chip);
		}
		const add = el('button', 'chip add', '+ Nova');
		add.addEventListener('click', () => { $('newchat').hidden = false; });
		bar.append(add);
	}

	function selectTab(id) {
		state.tab = id;
		renderTabs();
		renderChat(true);
		if (id !== undefined) {
			send({ t: 'chat.open', tab: id });
		}
	}

	function onChat(msg) {
		let cache = state.chat.get(msg.tab);
		if (!cache || msg.full) {
			cache = { order: [], messages: new Map() };
			state.chat.set(msg.tab, cache);
		}
		for (const m of msg.messages) {
			cache.messages.set(m.id, m);
		}
		cache.order = msg.order;
		cache.running = msg.running;
		cache.needsInput = msg.needsInput;
		for (const id of [...cache.messages.keys()]) {
			if (!cache.order.includes(id)) { cache.messages.delete(id); }
		}
		const tab = state.tabs.find(t => t.id === msg.tab);
		if (tab) { tab.running = msg.running; tab.needsInput = msg.needsInput; }
		if (msg.tab === state.tab) {
			renderChat(msg.full, msg.full ? undefined : msg.messages.map(m => m.id));
		}
	}

	function nearBottom() {
		const log = $('chat-log');
		return log.scrollHeight - log.scrollTop - log.clientHeight < 120;
	}

	function scrollChat(force) {
		const log = $('chat-log');
		if (force || nearBottom()) {
			requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
		}
	}

	function messageNode(m) {
		const wrap = el('div', 'msg');
		wrap.dataset.id = m.id;
		if (m.prompt) {
			wrap.append(el('div', 'msg-user', m.prompt));
		}
		const agent = el('div', `msg-agent${!m.complete ? ' pending' : ''}`);
		agent.innerHTML = m.html; // rendered on the PC by markdown-it with raw HTML turned off
		agent.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
		if (m.waiting !== undefined && m.waiting !== null) {
			agent.append(el('div', 'waiting', `Aguardando você${m.waiting ? `: ${m.waiting}` : ''}`));
		}
		if (m.canceled) {
			agent.append(el('div', 'canceled', 'Interrompido.'));
		}
		wrap.append(agent, el('div', 'msg-time', fmtTime(m.timestamp)));
		return wrap;
	}

	function renderChat(full, changed) {
		const log = $('chat-log');
		const cache = state.chat.get(state.tab);
		const stick = full || nearBottom();
		if (!cache) {
			log.replaceChildren(el('p', 'empty', state.tabs.length ? 'Carregando…' : 'Nenhuma aba de chat aberta no PC.'));
			updateComposer();
			return;
		}
		const current = [...log.querySelectorAll('.msg')].map(n => n.dataset.id);
		if (full || !changed || current.join() !== cache.order.join()) {
			log.replaceChildren(...cache.order.map(id => messageNode(cache.messages.get(id))));
			if (!cache.order.length) {
				log.append(el('p', 'empty', 'Aba vazia. Escreva a primeira mensagem.'));
			}
		} else {
			for (const id of changed) {
				const old = log.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
				const m = cache.messages.get(id);
				if (old && m) { old.replaceWith(messageNode(m)); }
			}
		}
		updateComposer();
		if (stick) { scrollChat(true); }
	}

	function updateComposer() {
		const cache = state.chat.get(state.tab);
		const running = !!(cache && cache.running);
		$('chat-stop').hidden = !running;
		renderTabsDotsOnly();
	}

	function renderTabsDotsOnly() {
		const chips = $('chat-tabs').querySelectorAll('.chip:not(.add)');
		state.tabs.forEach((tab, i) => {
			const dot = chips[i] && chips[i].querySelector('.dot');
			if (dot) { dot.className = `dot${tab.needsInput ? ' waiting' : tab.running ? ' running' : tab.unseen ? ' unseen' : ''}`; }
		});
	}

	const chatInput = $('chat-input');
	chatInput.addEventListener('input', () => {
		chatInput.style.height = 'auto';
		chatInput.style.height = `${Math.min(chatInput.scrollHeight, window.innerHeight * 0.4)}px`;
	});
	chatInput.addEventListener('keydown', e => {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
			e.preventDefault();
			$('chat-form').requestSubmit();
		}
	});
	$('chat-form').addEventListener('submit', async e => {
		e.preventDefault();
		const text = chatInput.value.trim();
		if (!text || state.tab === undefined) { return; }
		$('chat-send').disabled = true;
		try {
			await api('/api/chat/send', { tab: state.tab, text });
			chatInput.value = '';
			chatInput.style.height = 'auto';
			scrollChat(true);
		} catch (error) {
			toast(`Não enviei: ${error.message}`, 4000);
		} finally {
			$('chat-send').disabled = false;
		}
	});
	$('chat-stop').addEventListener('click', () => api('/api/chat/cancel', { tab: state.tab }).catch(e => toast(e.message)));

	// New tab
	$('new-chat').addEventListener('click', () => { $('menu').hidden = true; $('newchat').hidden = false; });
	$('newchat-cancel').addEventListener('click', () => { $('newchat').hidden = true; });
	$('newchat-form').addEventListener('submit', async e => {
		e.preventDefault();
		$('newchat').hidden = true;
		state.awaitingNewTab = true;
		try {
			const result = await api('/api/chat/new', { provider: $('newchat-provider').value, prompt: $('newchat-prompt').value.trim() || undefined });
			$('newchat-prompt').value = '';
			if (result && result.opened === false) {
				state.awaitingNewTab = false;
				toast(result.error || 'Não consegui abrir a aba.', 4000);
			}
		} catch (error) {
			state.awaitingNewTab = false;
			toast(error.message, 4000);
		}
	});

	// #endregion

	// #region Permissions

	function onPermissions(list) {
		state.perms = list || [];
		$('perm-badge').hidden = !state.perms.length;
		$('perm-badge').textContent = state.perms.length > 1 ? `${state.perms.length} permissões` : 'Permissão';
		const fresh = state.perms.some(p => !state.seenPerms.has(p.id));
		state.perms.forEach(p => state.seenPerms.add(p.id));
		renderPermissions();
		if (!state.perms.length) {
			$('perm').hidden = true;
		} else if (fresh) {
			$('perm').hidden = false;
			if (navigator.vibrate) { navigator.vibrate([120, 60, 120]); }
		}
	}

	function renderPermissions() {
		const list = $('perm-list');
		list.replaceChildren();
		for (const p of state.perms) {
			const card = el('div', 'perm-card');
			card.append(el('h2', '', `${p.agent} quer executar`));
			card.append(el('div', 'detail', p.detail ? `${p.title}\n${p.detail}` : p.title));
			const options = el('div', 'options');
			for (const o of p.options) {
				const cls = /^allow/.test(o.kind || '') ? 'allow' : /^reject/.test(o.kind || '') ? 'reject' : '';
				const b = el('button', cls, o.name);
				b.addEventListener('click', () => answer(p.id, o.optionId));
				options.append(b);
			}
			card.append(options);
			const later = el('button', 'ghost', 'Decidir depois');
			later.addEventListener('click', () => { $('perm').hidden = true; });
			card.append(later);
			list.append(card);
		}
	}

	async function answer(id, optionId) {
		try {
			await api('/api/permission', { id, optionId });
		} catch {
			toast('Esse pedido já foi respondido.');
		}
	}

	$('perm-badge').addEventListener('click', () => { $('perm').hidden = false; });

	// #endregion

	// #region Files

	async function loadRoots() {
		try {
			state.roots = await api('/api/roots');
		} catch (error) {
			toast(error.message);
			return;
		}
		if (state.roots.length === 1) {
			state.root = state.roots[0];
			openDir(state.root.path);
		} else {
			renderRoots();
		}
	}

	function renderRoots() {
		state.dir = undefined;
		$('crumbs').replaceChildren(el('span', '', 'Pastas do workspace'));
		const list = $('file-list');
		list.replaceChildren();
		if (!state.roots.length) {
			list.append(el('p', 'empty', 'Nenhuma pasta aberta na Nova IDE do PC.'));
		}
		for (const root of state.roots) {
			const li = el('li');
			li.append(el('span', '', '📂'), el('span', 'name', root.name));
			li.addEventListener('click', () => { state.root = root; openDir(root.path); });
			list.append(li);
		}
	}

	function splitPath(p) {
		return p.split(/[\\/]+/).filter(Boolean);
	}

	function renderCrumbs(dir) {
		const crumbs = $('crumbs');
		crumbs.replaceChildren();
		if (state.roots.length > 1) {
			const all = el('button', '', '⌂');
			all.addEventListener('click', renderRoots);
			crumbs.append(all, el('span', '', '/'));
		}
		const root = state.root;
		const sep = root.path.includes('\\') ? '\\' : '/';
		const rel = splitPath(dir.slice(root.path.length));
		const rootBtn = el('button', '', root.name);
		rootBtn.addEventListener('click', () => openDir(root.path));
		crumbs.append(rootBtn);
		let acc = root.path.replace(/[\\/]+$/, '');
		for (const part of rel) {
			acc = `${acc}${sep}${part}`;
			const target = acc;
			const b = el('button', '', part);
			b.addEventListener('click', () => openDir(target));
			crumbs.append(el('span', '', '/'), b);
		}
		crumbs.scrollLeft = crumbs.scrollWidth;
	}

	async function openDir(dir) {
		let entries;
		try {
			entries = await api(`/api/list?path=${encodeURIComponent(dir)}`);
		} catch (error) {
			toast(error.message);
			return;
		}
		state.dir = dir;
		renderCrumbs(dir);
		const list = $('file-list');
		list.replaceChildren();
		if (!entries.length) {
			list.append(el('p', 'empty', 'Pasta vazia.'));
		}
		for (const entry of entries) {
			const li = el('li', entry.heavy ? 'heavy' : '');
			li.append(el('span', '', entry.dir ? '📁' : fileIcon(entry.name)), el('span', 'name', entry.name), el('span', 'meta', entry.dir ? '' : fmtSize(entry.size)));
			li.addEventListener('click', () => entry.dir ? openDir(entry.path) : openFile(entry.path, entry.name));
			list.append(li);
		}
		list.scrollTop = 0;
	}

	function fileIcon(name) {
		const ext = (name.split('.').pop() || '').toLowerCase();
		if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(ext)) { return '🖼️'; }
		if (['mp4', 'webm', 'mp3', 'wav', 'ogg'].includes(ext)) { return '🎞️'; }
		if (ext === 'pdf') { return '📕'; }
		if (ext === 'md') { return '📝'; }
		return '📄';
	}

	const MAX_LINES = 4000;

	async function openFile(path, name) {
		let file;
		try {
			file = await api(`/api/file?path=${encodeURIComponent(path)}`);
		} catch (error) {
			toast(error.message);
			return;
		}
		state.viewer = { file, mode: file.html ? 'rendered' : 'code', wrap: false, lines: MAX_LINES };
		$('viewer-title').textContent = name;
		$('viewer').hidden = false;
		renderViewer();
	}

	function renderViewer() {
		const { file } = state.viewer;
		const body = $('viewer-body');
		body.replaceChildren();
		body.scrollTop = 0;
		const modeBtn = $('viewer-mode');
		modeBtn.hidden = file.kind !== 'text';
		const rawUrl = `/api/raw?path=${encodeURIComponent(file.path)}`;
		if (file.kind === 'raw') {
			if (file.contentType.startsWith('image/')) {
				const img = el('img');
				img.src = rawUrl;
				img.alt = '';
				body.append(img);
			} else if (file.contentType.startsWith('video/') || file.contentType.startsWith('audio/')) {
				const media = el(file.contentType.startsWith('video/') ? 'video' : 'audio');
				media.src = rawUrl;
				media.controls = true;
				body.append(media);
			} else {
				const link = el('a', '', 'Abrir o PDF');
				link.href = rawUrl;
				link.target = '_blank';
				const note = el('p', 'note');
				note.append(link, document.createTextNode(` (${fmtSize(file.size)})`));
				body.append(note);
				const frame = el('iframe');
				frame.src = rawUrl;
				body.append(frame);
			}
			return;
		}
		if (file.kind === 'binary') {
			body.append(el('p', 'empty', `Arquivo binário (${fmtSize(file.size)}): não dá para mostrar aqui.`));
			return;
		}
		if (file.truncated) {
			body.append(el('p', 'note', `Mostrando os primeiros 2 MB de ${fmtSize(file.size)}.`));
		}
		if (state.viewer.mode === 'rendered' && file.html) {
			modeBtn.textContent = 'Código';
			const md = el('div', 'markdown msg-agent');
			md.innerHTML = file.html; // markdown-it on the PC, raw HTML off
			md.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
			body.append(md);
			return;
		}
		modeBtn.textContent = file.html ? 'Ver formatado' : state.viewer.wrap ? 'Sem quebra' : 'Quebrar linhas';
		const lines = file.text.split(/\r?\n/);
		const code = el('div', `code${state.viewer.wrap ? ' wrap' : ''}`);
		const shown = Math.min(lines.length, state.viewer.lines);
		const frag = document.createDocumentFragment();
		for (let i = 0; i < shown; i++) {
			const row = el('div', 'ln');
			row.dataset.n = String(i + 1);
			row.append(el('span', '', lines[i] || ' '));
			frag.append(row);
		}
		code.append(frag);
		body.append(code);
		if (shown < lines.length) {
			const more = el('button', 'ghost', `Mostrar mais (${lines.length - shown} linhas)`);
			more.style.margin = '12px';
			more.addEventListener('click', () => { state.viewer.lines += MAX_LINES; renderViewer(); });
			body.append(more);
		}
	}

	$('viewer-mode').addEventListener('click', () => {
		const v = state.viewer;
		if (v.file.html) {
			v.mode = v.mode === 'rendered' ? 'code' : 'rendered';
		} else {
			v.wrap = !v.wrap;
		}
		renderViewer();
	});
	$('viewer-close').addEventListener('click', () => { $('viewer').hidden = true; $('viewer-body').replaceChildren(); });
	$('viewer-open').addEventListener('click', () => api('/api/open', { path: state.viewer.file.path }).then(() => toast('Aberto no PC.')).catch(e => toast(e.message)));

	// #endregion

	// #region Terminal

	function onTerminals(list) {
		state.terminals = list || [];
		const ids = state.terminals.map(t => t.id);
		if (state.term === undefined || !ids.includes(state.term)) {
			const active = state.terminals.find(t => t.active) || state.terminals[0];
			selectTerminal(active ? active.id : undefined);
		} else {
			const info = state.terminals.find(t => t.id === state.term);
			if (info && info.cols && info.cols !== state.termCols) {
				state.termCols = info.cols;
				fitTerminal();
			}
			renderTerminalTabs();
		}
	}

	function renderTerminalTabs() {
		const bar = $('term-tabs');
		bar.replaceChildren();
		for (const t of state.terminals) {
			const chip = el('button', `chip${t.id === state.term ? ' active' : ''}`);
			chip.append(el('span', 'label', t.name));
			chip.addEventListener('click', () => selectTerminal(t.id));
			bar.append(chip);
		}
		const add = el('button', 'chip add', '+ Novo');
		add.addEventListener('click', async () => {
			try {
				const t = await api('/api/terminal/new', {});
				selectTerminal(t.id);
			} catch (error) {
				toast(error.message);
			}
		});
		bar.append(add);
		if (!state.terminals.length) {
			state.xterm && state.xterm.reset();
		}
	}

	function selectTerminal(id) {
		state.term = id;
		renderTerminalTabs();
		if (id !== undefined) {
			send({ t: 'term.open', id });
		}
	}

	const TERMINAL_REPLY = /^(\x1b\[[?>=]?[\d;]*[cRnty]|\x1b\[[IO]|\x1b\][\s\S]*?(\x07|\x1b\\)|\x1bP[\s\S]*?\x1b\\)+$/;

	function ensureXterm() {
		if (state.xterm || !window.Terminal) {
			return;
		}
		const term = new window.Terminal({
			fontFamily: 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace',
			fontSize: 12,
			scrollback: 5000,
			cursorBlink: false,
			convertEol: false,
			allowProposedApi: false,
			theme: { background: '#001e26', foreground: '#e4ecee', cursor: '#f0c43c', selectionBackground: '#0e4b59' },
		});
		state.fit = window.FitAddon ? new window.FitAddon.FitAddon() : undefined;
		if (state.fit) { term.loadAddon(state.fit); }
		term.open($('term'));
		// The terminal on the PC already answers the shell's queries (device attributes, cursor position,
		// colors, focus); the copies this xterm makes must not reach the shell as if typed.
		term.onData(data => {
			if (!TERMINAL_REPLY.test(data)) {
				sendTerminal(data);
			}
		});
		state.xterm = term;
		window.addEventListener('resize', () => fitTerminal());
	}

	/** Same columns as the terminal on the PC (so its output lines up), with the font sized to fit the phone. */
	function fitTerminal() {
		const term = state.xterm;
		if (!term || state.view !== 'term') { return; }
		const width = $('term-wrap').clientWidth - 8;
		const cols = state.termCols || 80;
		const fontSize = Math.max(7, Math.min(14, Math.floor(width / (cols * 0.6))));
		if (term.options.fontSize !== fontSize) { term.options.fontSize = fontSize; }
		const proposed = state.fit && state.fit.proposeDimensions();
		const rows = proposed && proposed.rows ? proposed.rows : 30;
		term.resize(cols, Math.max(5, rows));
	}

	function onTermReset(msg) {
		if (msg.id !== state.term) { return; }
		ensureXterm();
		if (!state.xterm) { return; }
		state.termCols = msg.cols || 80;
		state.xterm.reset();
		fitTerminal();
		state.xterm.write(msg.data || '');
	}

	function sendTerminal(data) {
		if (state.term === undefined) {
			toast('Nenhum terminal aberto. Toque em "+ Novo".');
			return;
		}
		if (!state.terminalInput) {
			toast('Digitar no terminal pelo aparelho está desligado nas configurações da Nova.');
			return;
		}
		send({ t: 'term.input', id: state.term, data });
	}

	$('term-form').addEventListener('submit', e => {
		e.preventDefault();
		const input = $('term-input');
		sendTerminal(`${input.value}\r`);
		input.value = '';
	});
	document.querySelectorAll('#term-keys button').forEach(b => {
		b.addEventListener('click', () => sendTerminal(JSON.parse(`"${b.dataset.seq}"`)));
	});

	// #endregion

	// #region Integrated Browser

	function onPages(list) {
		state.pages = list || [];
		const ids = state.pages.map(p => p.id);
		if (!state.page || !ids.includes(state.page)) {
			const active = state.pages.find(p => p.active) || state.pages[0];
			state.page = active ? active.id : undefined;
			if (state.view === 'browser') {
				state.page ? openScreencast() : send({ t: 'browser.close' });
			}
		}
		renderPages();
	}

	function renderPages() {
		const bar = $('page-tabs');
		bar.replaceChildren();
		for (const p of state.pages) {
			const chip = el('button', `chip${p.id === state.page ? ' active' : ''}`);
			chip.append(el('span', 'label', p.title || p.url));
			chip.addEventListener('click', () => { state.page = p.id; renderPages(); openScreencast(); });
			bar.append(chip);
		}
		const add = el('button', 'chip add', '+ Abrir');
		add.addEventListener('click', () => {
			state.page = undefined;
			$('url-input').value = '';
			$('url-input').focus();
			renderPages();
		});
		bar.append(add);
		const page = state.pages.find(p => p.id === state.page);
		if (page && document.activeElement !== $('url-input')) {
			$('url-input').value = page.url;
		}
		$('screen-empty').hidden = !!page;
		if (!page) { $('screen').removeAttribute('src'); }
	}

	function openScreencast() {
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const wrap = $('screen-wrap');
		send({ t: 'browser.open', page: state.page, maxWidth: Math.round(Math.max(wrap.clientWidth, 360) * dpr), maxHeight: Math.round(Math.max(wrap.clientHeight, 480) * dpr) });
	}

	function onFrame(msg) {
		if (msg.page !== state.page || state.view !== 'browser') { return; }
		state.frame = { width: msg.width, height: msg.height };
		$('screen').src = `data:image/jpeg;base64,${msg.data}`;
		$('screen-empty').hidden = true;
	}

	function browserInput(input) {
		send({ t: 'browser.input', input });
	}

	const screenWrap = $('screen-wrap');
	let pointer;
	let scrollTimer;
	let pendingScroll = { dx: 0, dy: 0 };
	screenWrap.addEventListener('pointerdown', e => {
		pointer = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
		screenWrap.setPointerCapture(e.pointerId);
	});
	screenWrap.addEventListener('pointermove', e => {
		if (!pointer) { return; }
		const dx = e.clientX - pointer.lastX;
		const dy = e.clientY - pointer.lastY;
		if (!pointer.moved && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) > 8) {
			pointer.moved = true;
		}
		if (pointer.moved) {
			const rect = $('screen').getBoundingClientRect();
			const scale = rect.height ? state.frame.height / rect.height : 1;
			pendingScroll.dx -= dx * scale;
			pendingScroll.dy -= dy * scale;
			pointer.lastX = e.clientX;
			pointer.lastY = e.clientY;
			if (!scrollTimer) {
				scrollTimer = setTimeout(() => {
					scrollTimer = undefined;
					const pos = relative(pointer ? pointer.x : 0, pointer ? pointer.y : 0);
					browserInput({ kind: 'scroll', x: pos.x, y: pos.y, dx: Math.round(pendingScroll.dx), dy: Math.round(pendingScroll.dy) });
					pendingScroll = { dx: 0, dy: 0 };
				}, 60);
			}
		}
	});
	screenWrap.addEventListener('pointerup', e => {
		if (pointer && !pointer.moved && $('screen').getAttribute('src')) {
			const pos = relative(e.clientX, e.clientY);
			if (pos.inside) {
				browserInput({ kind: 'tap', x: pos.x, y: pos.y });
				const mark = el('span', 'tap-mark');
				const wrapRect = screenWrap.getBoundingClientRect();
				mark.style.left = `${e.clientX - wrapRect.left}px`;
				mark.style.top = `${e.clientY - wrapRect.top}px`;
				screenWrap.append(mark);
				setTimeout(() => mark.remove(), 500);
			}
		}
		pointer = undefined;
	});
	screenWrap.addEventListener('pointercancel', () => { pointer = undefined; });
	screenWrap.addEventListener('wheel', e => {
		e.preventDefault();
		const pos = relative(e.clientX, e.clientY);
		browserInput({ kind: 'scroll', x: pos.x, y: pos.y, dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) });
	}, { passive: false });

	function relative(clientX, clientY) {
		const rect = $('screen').getBoundingClientRect();
		const x = (clientX - rect.left) / rect.width;
		const y = (clientY - rect.top) / rect.height;
		return { x, y, inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
	}

	$('url-form').addEventListener('submit', async e => {
		e.preventDefault();
		const url = $('url-input').value.trim();
		if (!url) { return; }
		$('url-input').blur();
		try {
			if (state.page) {
				await api('/api/browser/navigate', { page: state.page, url });
			} else {
				const { id } = await api('/api/browser/open', { url });
				state.page = id;
				openScreencast();
			}
		} catch (error) {
			toast(error.message, 4000);
		}
	});
	$('nav-back').addEventListener('click', () => state.page && api('/api/browser/history', { page: state.page, delta: -1 }).catch(e => toast(e.message)));
	$('nav-fwd').addEventListener('click', () => state.page && api('/api/browser/history', { page: state.page, delta: 1 }).catch(e => toast(e.message)));
	$('nav-reload').addEventListener('click', () => state.page && api('/api/browser/reload', { page: state.page }).catch(e => toast(e.message)));
	$('type-form').addEventListener('submit', e => {
		e.preventDefault();
		typeInPage(true);
	});
	$('type-only').addEventListener('click', () => typeInPage(false));

	/** Types the box's text into the focused field of the page, then presses Enter when asked. */
	function typeInPage(enter) {
		const input = $('type-input');
		if (input.value) {
			browserInput({ kind: 'text', text: input.value });
			input.value = '';
		}
		if (enter) {
			browserInput({ kind: 'key', key: 'Enter' });
		}
	}
	document.querySelectorAll('#type-form [data-key]').forEach(b => {
		b.addEventListener('click', () => browserInput({ kind: 'key', key: b.dataset.key }));
	});

	// #endregion

	// #region Menu

	$('menu-btn').addEventListener('click', () => { $('menu').hidden = false; });
	$('menu-close').addEventListener('click', () => { $('menu').hidden = true; });
	$('menu').addEventListener('click', e => { if (e.target === $('menu')) { $('menu').hidden = true; } });
	$('newchat').addEventListener('click', e => { if (e.target === $('newchat')) { $('newchat').hidden = true; } });
	$('logout').addEventListener('click', async () => {
		if (!confirm('Desparear este aparelho? Para voltar vai precisar de um código novo do PC.')) { return; }
		await api('/api/logout', {}).catch(() => undefined);
		$('menu').hidden = true;
		showPair();
	});

	// #endregion

	boot();
})();
