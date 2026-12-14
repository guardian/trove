// Shared state, API, rendering helpers and the inspector dock.

export const state = {
	config: undefined,
	overview: undefined,
	views: new Map(),
	current: undefined,
};

const SETTINGS_KEY = 'trove-demo-settings-v1';
// v2: filters keyed by OpenSearch field path, see src/filters.ts
const FILTERS_KEY = 'trove-demo-filters-v2';

export const store = {
	settings: JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null'),
	filters: JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}'),
	save() {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
		localStorage.setItem(FILTERS_KEY, JSON.stringify(this.filters));
		listeners.forEach((fn) => fn());
	},
};
const listeners = new Set();
export const onSettingsChange = (fn) => listeners.add(fn);

/** Only filters with values, so requests stay readable in the inspector. */
export const activeFilters = () => pruneFilters(store.filters);

const filled = (v) => v !== undefined && v !== null && v !== '';

export function pruneFilters(f = {}) {
	const fields = {};
	for (const [path, v] of Object.entries(f.fields ?? {})) {
		if (typeof v === 'string') {
			if (v.trim()) fields[path] = v.trim();
		} else if (typeof v === 'boolean') {
			fields[path] = v;
		} else if (v && typeof v === 'object') {
			const o = {};
			if (v.include?.length) o.include = v.include;
			if (v.exclude?.length) o.exclude = v.exclude;
			if (v.all && v.include?.length > 1) o.all = true;
			if (filled(v.gte)) o.gte = v.gte;
			if (filled(v.lte)) o.lte = v.lte;
			if (Object.keys(o).length) fields[path] = o;
		}
	}
	const exists = Object.fromEntries(
		Object.entries(f.exists ?? {}).filter(([, v]) => typeof v === 'boolean'),
	);
	return {
		...(Object.keys(fields).length ? { fields } : {}),
		...(Object.keys(exists).length ? { exists } : {}),
	};
}

export async function api(path, body) {
	const res = await fetch(`/api/${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const json = await res.json();
	if (!res.ok || json.error) {
		throw new Error(json.error ?? res.statusText);
	}
	return json;
}

export const esc = (s) =>
	String(s ?? '').replace(
		/[&<>"']/g,
		(c) =>
			({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
				c
			],
	);
export const stripHtml = (s) => {
	const d = document.createElement('div');
	d.innerHTML = s ?? '';
	return d.textContent ?? '';
};
export const fmt = (n, d = 3) =>
	n === undefined || n === null || Number.isNaN(n) ? '–' : Number(n).toFixed(d);
export const ms = (n) =>
	n === undefined || n === null || Number.isNaN(n)
		? '–'
		: n < 10
			? `${n.toFixed(1)}ms`
			: n < 10000
				? `${Math.round(n)}ms`
				: `${(n / 1000).toFixed(1)}s`;
export const int = (n) => (n === undefined ? '–' : Number(n).toLocaleString());
export const pct = (n, d = 1) =>
	n === undefined ? '–' : `${(n * 100).toFixed(d)}%`;
export const ago = (iso) => {
	if (!iso) return '';
	const m = (Date.now() - new Date(iso).getTime()) / 60000;
	if (m < 60) return `${Math.round(m)}m ago`;
	if (m < 1440) return `${Math.round(m / 60)}h ago`;
	if (m < 1440 * 60) return `${Math.round(m / 1440)}d ago`;
	return new Date(iso).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});
};

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const pillarColour = (pillarId) =>
	({
		'pillar/news': 'var(--news)',
		'pillar/opinion': 'var(--opinion)',
		'pillar/sport': 'var(--sport)',
		'pillar/arts': 'var(--culture)',
		'pillar/lifestyle': 'var(--lifestyle)',
	})[pillarId] ?? 'var(--border)';
export const pillarHex = (pillarId) =>
	({
		'pillar/news': '#ff5b5b',
		'pillar/opinion': '#ff8a3d',
		'pillar/sport': '#4fb3ff',
		'pillar/arts': '#d6b37f',
		'pillar/lifestyle': '#ff6fb5',
	})[pillarId] ?? '#8b95a7';

export const palette = [
	'#ffe500',
	'#4fc3f7',
	'#ff6b6b',
	'#3ddc97',
	'#c792ea',
	'#ff9f43',
	'#00d2d3',
	'#f368e0',
	'#a3cb38',
	'#ff7979',
	'#7ed6df',
	'#e056fd',
	'#badc58',
	'#f9ca24',
	'#686de0',
	'#95afc0',
];

export function toast(msg, ms_ = 2200) {
	const t = document.createElement('div');
	t.className = 'toast';
	t.textContent = msg;
	document.body.append(t);
	setTimeout(() => t.remove(), ms_);
}

export const spinner = (label = '') =>
	`<span class="spinner"></span> <span class="muted">${esc(label)}</span>`;
export const errorBox = (e) =>
	`<div class="error">${esc(e.message ?? e)}</div>`;

/** Runs an async action with a busy button and error reporting into `out`. */
export async function busy(button, out, fn) {
	const label = button?.innerHTML;
	if (button) {
		button.disabled = true;
		button.innerHTML = `<span class="spinner"></span>`;
	}
	try {
		return await fn();
	} catch (e) {
		console.error(e);
		if (out) out.innerHTML = errorBox(e);
		else toast(e.message);
	} finally {
		if (button) {
			button.disabled = false;
			button.innerHTML = label;
		}
	}
}

export function json(value) {
	const s = JSON.stringify(value, null, 2) ?? 'undefined';
	return esc(s).replace(
		/(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/g,
		(m, str, colon, bool, num) => {
			if (str)
				return colon
					? `<span class="j-key">${str}</span>${colon}`
					: `<span class="j-str">${str}</span>`;
			if (bool) return `<span class="j-bool">${bool}</span>`;
			return `<span class="j-num">${num}</span>`;
		},
	);
}

// Thumbnails and canonical URLs come from CAPI, fetched in batches after results render
const capiCache = new Map();
export async function fetchCapi(ids) {
	const missing = [...new Set(ids)].filter((id) => !capiCache.has(id));
	if (missing.length && state.config?.capi) {
		try {
			Object.entries(await api('capi', { ids: missing })).forEach(
				([id, info]) => capiCache.set(id, info),
			);
		} catch (e) {
			console.warn(e);
		}
	}
}
export const hasCapi = (id) => capiCache.has(id);
export async function hydrateThumbs(root = document) {
	const els = $$('[data-thumb]', root).filter((e) => !e.dataset.done);
	await fetchCapi(els.map((e) => e.dataset.thumb));
	for (const el of els) {
		const info = capiCache.get(el.dataset.thumb);
		el.dataset.done = '1';
		if (info?.thumbnail) {
			el.style.backgroundImage = `url("${info.thumbnail}")`;
		}
	}
}
export const thumbnailOf = (id) => capiCache.get(id)?.thumbnail;

const signalChips = (r) => {
	const s = r.signals ?? {};
	const out = [];
	if (s.semantic)
		out.push(
			`<span class="sig sem" title="k-NN rank and cosine">k-NN #${s.semantic.rank} · cos ${fmt(s.semantic.cosine)}</span>`,
		);
	if (s.fields)
		Object.entries(s.fields).forEach(([f, v]) =>
			out.push(
				`<span class="sig sem" title="${esc(f)}">${esc(shortField(f))} #${v.rank} · ${fmt(v.cosine, 2)}</span>`,
			),
		);
	if (s.lexical)
		out.push(
			`<span class="sig lex" title="BM25 rank and score">BM25 #${s.lexical.rank} · ${fmt(s.lexical.score, 2)}</span>`,
		);
	if (s.fused !== undefined)
		out.push(
			`<span class="sig" title="Fused score">fused ${fmt(s.fused, 4)}</span>`,
		);
	if (s.decay !== undefined)
		out.push(
			`<span class="sig" title="Recency decay factor">decay ×${fmt(s.decay, 2)}</span>`,
		);
	if (s.preMmrRank !== undefined && s.preMmrRank !== r.rank) {
		const d = s.preMmrRank - r.rank;
		out.push(
			`<span class="sig ${d > 0 ? 'up' : 'down'}" title="Moved by MMR">MMR ${d > 0 ? '▲' : '▼'}${Math.abs(d)} (was #${s.preMmrRank})</span>`,
		);
	}
	return out.join('');
};

export const shortField = (f) =>
	({
		headline: 'HL',
		standfirst: 'SF',
		headlineAndStandfirst: 'HL+SF',
		bodyTextPreview: 'Body',
	})[f] ?? f;

/** A result card. `opts.compact` for dense columns. */
export function card(r, opts = {}) {
	const pillar = pillarColour(r.pillarId);
	const cos = r.cosine;
	const highlight = r.highlight?.['headline.value']?.[0];
	return `<div class="card ${opts.compact ? 'compact' : ''}" data-id="${esc(r.id)}" style="--pillar:${pillar}">
		<div class="rank">${r.rank ?? ''}</div>
		<div class="thumb" data-thumb="${esc(r.id)}"${r.thumbnail ? ` data-done="1" style="background-image:url('${esc(r.thumbnail)}')"` : ''}></div>
		<div>
			<a class="headline" href="https://www.theguardian.com/${esc(r.id)}" target="_blank" rel="noreferrer">${highlight ? sanitiseHighlight(highlight) : esc(r.headline)}</a>
			${opts.compact ? '' : `<div class="standfirst">${esc(stripHtml(r.standfirst))}</div>`}
			<div class="meta">
				<span class="section">${esc(r.sectionId)}</span>
				<span>${ago(r.webPublicationDate)}</span>
				${opts.compact ? '' : `<span>${int(r.wordCount)} words</span>`}
				${cos !== undefined ? `<span class="mono" title="Cosine similarity to the query">cos ${fmt(cos)}</span><div class="scorebar"><div style="width:${Math.max(0, cos) * 100}%"></div></div>` : ''}
				${opts.extra ?? ''}
			</div>
			${opts.compact ? '' : `<div class="meta signals">${signalChips(r)}</div>`}
			${
				opts.actions === false
					? ''
					: `<div class="actions">
				<button class="small ghost" data-act="like">≈ Like this</button>
				<button class="small ghost" data-act="vectors">⌗ Vectors</button>
				<button class="small ghost" data-act="algebra">± Algebra</button>
				<button class="small ghost" data-act="image">◫ Search by its image</button>
				<button class="small ghost" data-act="copy">⧉ Copy id</button>
			</div>`
			}
		</div>
	</div>`;
}

/** Highlights are HTML from OpenSearch: escape everything but the <mark> tags. */
const sanitiseHighlight = (s) =>
	esc(s).replace(/&lt;(\/?)mark&gt;/g, '<$1mark>');

/** Card actions are delegated, so every list gets them for free. */
document.addEventListener('click', (e) => {
	const btn = e.target.closest('[data-act]');
	if (!btn) return;
	const id = btn.closest('[data-id]')?.dataset.id;
	if (!id) return;
	const act = btn.dataset.act;
	if (act === 'like') go('similar', { id });
	if (act === 'vectors') go('vectors', { id });
	if (act === 'algebra') go('algebra', { addArticle: id });
	if (act === 'copy')
		navigator.clipboard.writeText(id).then(() => toast('Copied'));
	if (act === 'image') {
		const src = thumbnailOf(id);
		if (!src) return toast('No thumbnail for this article');
		go('search', { imageUrl: src, text: '', run: true });
	}
});

export function go(view, params) {
	const v = state.views.get(view);
	if (!v) return;
	$$('#tabs button').forEach((b) =>
		b.classList.toggle('active', b.dataset.view === view),
	);
	$$('.view').forEach((el) =>
		el.classList.toggle('active', el.id === `view-${view}`),
	);
	state.current = view;
	history.replaceState(null, '', `#${view}`);
	if (!v.mounted) {
		v.mount($(`#view-${view}`));
		v.mounted = true;
	}
	v.show?.(params ?? {});
	window.scrollTo({ top: 0 });
}

// Inspector dock: every OpenSearch request behind the last action, with timings and the DSL
let traces = [];
let selected = 0;
export function inspect(newTraces, summary = {}) {
	traces = newTraces ?? [];
	selected = 0;
	const total = traces.reduce((s, t) => s + (t.tookMs ?? 0), 0);
	$('#dock-summary').innerHTML =
		`${traces.length} request${traces.length === 1 ? '' : 's'} · OpenSearch took Σ ${ms(total)}${
			summary.embed !== undefined
				? ` · embed ${ms(summary.embed)}${summary.cached ? ' (cached)' : ''}`
				: ''
		}${summary.total !== undefined ? ` · total ${ms(summary.total)}` : ''}`;
	renderDock();
}
function renderDock() {
	$('#dock-list').innerHTML =
		`<div class="dock-item muted"><span>request</span><span>took</span><span>rtt</span><span>hits</span></div>` +
		traces
			.map(
				(
					t,
					i,
				) => `<div class="dock-item ${i === selected ? 'sel' : ''}" data-i="${i}">
			<span>${esc(t.label)}</span><span>${ms(t.tookMs)}</span><span>${ms(t.rttMs)}</span><span>${t.hits ?? ''}</span></div>`,
			)
			.join('');
	const t = traces[selected];
	$('#dock-detail').innerHTML = t
		? `<div class="row small"><b>${esc(t.label)}</b><span class="muted">POST /${esc(state.config?.index)}/_search · total hits ${t.total ?? '–'}</span>
			<button class="small" id="copy-dsl">Copy DSL</button><button class="small" id="to-console">Open in console</button></div>
			<pre class="json">${json(t.request)}</pre>`
		: '<div class="muted small">No requests yet</div>';
	$$('.dock-item[data-i]').forEach((el) =>
		el.addEventListener('click', () => {
			selected = Number(el.dataset.i);
			renderDock();
		}),
	);
	$('#copy-dsl')?.addEventListener('click', () =>
		navigator.clipboard
			.writeText(JSON.stringify(t.request, null, 2))
			.then(() => toast('Copied')),
	);
	$('#to-console')?.addEventListener('click', () =>
		go('console', { body: t.request }),
	);
}

/** A stacked timing waterfall for one action. */
export function waterfall(rows) {
	const total = Math.max(1, ...rows.map((r) => (r.start ?? 0) + r.ms));
	return `<div class="waterfall">${rows
		.map(
			(r) => `<div class="wrow"><span class="muted">${esc(r.label)}</span>
			<div class="track"><div class="bar" style="left:${((r.start ?? 0) / total) * 100}%;width:${Math.max(0.5, (r.ms / total) * 100)}%;background:${r.colour}"></div></div>
			<span style="text-align:right">${ms(r.ms)}</span></div>`,
		)
		.join('')}</div>`;
}

export const kpi = (label, value, sub = '') =>
	`<div class="kpi"><div class="l">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;

export function readImageFile(file) {
	return new Promise((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(r.result);
		r.onerror = reject;
		r.readAsDataURL(file);
	});
}

export const fieldOptions = (selected) =>
	(state.config?.fields ?? [])
		.map(
			(f) =>
				`<option value="${f}" ${f === selected ? 'selected' : ''}>${f}</option>`,
		)
		.join('');

export const tooltip = {
	el: () => $('#tooltip'),
	show(html, x, y) {
		const el = this.el();
		el.innerHTML = html;
		el.style.display = 'block';
		el.style.left = `${Math.min(window.innerWidth - 380, x + 14)}px`;
		el.style.top = `${y + 14}px`;
	},
	hide() {
		this.el().style.display = 'none';
	},
};
