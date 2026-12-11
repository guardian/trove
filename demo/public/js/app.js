import {
	$,
	$$,
	api,
	esc,
	go,
	int,
	onSettingsChange,
	state,
	store,
	toast,
	activeFilters,
} from './core.js';
import algebra from './views/algebra.js';
import compare from './views/compare.js';
import consoleView from './views/console.js';
import galaxy from './views/galaxy.js';
import indexView from './views/index.js';
import quality from './views/quality.js';
import search from './views/search.js';
import similar from './views/similar.js';
import telemetry from './views/telemetry.js';
import vectors from './views/vectors.js';

const views = [
	search,
	compare,
	similar,
	algebra,
	galaxy,
	indexView,
	vectors,
	quality,
	consoleView,
	telemetry,
];

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
const set = (obj, path, value) => {
	const keys = path.split('.');
	const last = keys.pop();
	const target = keys.reduce((o, k) => (o[k] ??= {}), obj);
	target[last] = value;
};

function drawer() {
	const s = store.settings;
	const f = store.filters;
	const d = state.config.defaults;
	const fields = state.config.fields;
	const ov = state.overview;
	const num = (path, label, help = '', attrs = '') =>
		`<label class="field">${label}<input type="number" data-path="${path}" data-type="number" value="${get(s, path) ?? ''}" ${attrs}/>${help ? `<span class="help">${help}</span>` : ''}</label>`;
	const slider = (path, label, min, max, step, help = '') =>
		`<label class="field">${label}<div class="slider"><input type="range" data-path="${path}" data-type="number" min="${min}" max="${max}" step="${step}" value="${get(s, path)}"/><output>${get(s, path)}</output></div>${help ? `<span class="help">${help}</span>` : ''}</label>`;
	const check = (path, label) =>
		`<label class="check"><input type="checkbox" data-path="${path}" data-type="bool" ${get(s, path) ? 'checked' : ''}/>${label}</label>`;
	const select = (path, label, options, help = '') =>
		`<label class="field">${label}<select data-path="${path}" data-type="string">${options
			.map(
				(o) =>
					`<option value="${o.value ?? o}" ${(o.value ?? o) === get(s, path) ? 'selected' : ''}>${o.label ?? o}</option>`,
			)
			.join(
				'',
			)}</select>${help ? `<span class="help">${help}</span>` : ''}</label>`;
	const chips = (key, values) =>
		`<div class="multi">${values
			.map(
				(v) =>
					`<span class="chip ${(f[key] ?? []).includes(v.key) ? 'on' : ''}" data-filter="${key}" data-value="${esc(v.key)}">${esc(String(v.key).replace(/^(pillar|tone)\//, ''))} <span class="muted">${int(v.doc_count)}</span></span>`,
			)
			.join('')}</div>`;
	$('#drawer').innerHTML = `
	<div class="row" style="margin-bottom:12px"><h3 style="margin:0">Tuning</h3><span class="spacer"></span>
		<button class="small" id="reset-settings">Reset</button><button class="small" id="close-drawer">✕</button></div>
	<p class="help">Applies to every view. Every request is shown verbatim in the inspector (<b>i</b>).</p>
	<fieldset><legend>Retrieval</legend>
		${select('field', 'Embedding field', fields, 'Which of the article’s Marengo 3.0 vectors to search')}
		<label class="field">Multi-field ensemble<div class="row">${fields.map((x) => `<label class="check"><input type="checkbox" data-ensemble="${x}" ${s.ensemble?.includes(x) ? 'checked' : ''}/>${x}</label>`).join('')}</div>
		<span class="help">With 2+ fields: one k-NN per field, then fused (RRF/linear below)</span></label>
		<div class="grid cols-3">${num('size', 'Results')}${num('k', 'k')}${num('candidates', 'Candidate pool', '', 'title="Retrieved before fusion/rerank"')}</div>
		${select('retrieval', 'Mode', [
			{ value: 'topk', label: 'Top-k (approximate k-NN)' },
			{ value: 'radial', label: 'Radial (min similarity threshold)' },
		])}
		${slider('minCosine', 'Radial threshold (cosine)', -0.2, 1, 0.01, 'Sent as min_score = (1 + cos) / 2')}
		${select(
			'filterMode',
			'Filtering',
			[
				{ value: 'efficient', label: 'Efficient (filter inside k-NN)' },
				{ value: 'post', label: 'Post-filter (k-NN then filter)' },
			],
			'Post-filtering shows the classic “fewer than k results” failure',
		)}
		${num('efSearch', 'ef_search (blank = engine default)', 'method_parameters.ef_search. May be rejected by Serverless', 'placeholder="default"')}
		${check('fetchVectors', 'Return vectors (exact cosines, diversity stats)')}
	</fieldset>
	<fieldset><legend>Hybrid</legend>
		${select('fusion', 'Fusion', [
			{ value: 'rrf', label: 'Reciprocal Rank Fusion' },
			{ value: 'linear', label: 'Linear (min-max normalised)' },
		])}
		${slider('alpha', 'Semantic weight α', 0, 1, 0.05, 'Lexical weight is 1 − α')}
		${num('rrfK', 'RRF k constant')}
		<div class="grid cols-2">${Object.keys(d.lexicalBoosts)
			.map((k) =>
				num(`lexicalBoosts.${k}`, `BM25 boost: ${k}`, '', 'step="0.5" min="0"'),
			)
			.join('')}</div>
	</fieldset>
	<fieldset><legend>Re-ranking</legend>
		${check('mmr.enabled', 'MMR diversification')}
		${slider('mmr.lambda', 'MMR λ (1 = pure relevance)', 0, 1, 0.05)}
		${check('decay.enabled', 'Recency decay')}
		<div class="grid cols-2">${num('decay.halfLifeDays', 'Half-life (days)', '', 'step="0.5"')}${slider('decay.weight', 'Decay weight', 0, 1, 0.05)}</div>
	</fieldset>
	<fieldset><legend>Filters</legend>
		<label class="field">Sections</label>${chips('sections', ov?.sections ?? [])}
		<label class="field">Pillars</label>${chips(
			'pillars',
			(ov?.pillars ?? []).filter((p) => p.key !== '(none)'),
		)}
		<label class="field">Tone</label>${chips('tones', ov?.tones ?? [])}
		<div class="grid cols-2">
			<label class="field">Published from<input type="date" data-filter-input="from" value="${f.from ?? ''}"/></label>
			<label class="field">Published to<input type="date" data-filter-input="to" value="${f.to ?? ''}"/></label>
			<label class="field">Min words<input type="number" data-filter-input="minWords" value="${f.minWords ?? ''}"/></label>
			<label class="field">Max words<input type="number" data-filter-input="maxWords" value="${f.maxWords ?? ''}"/></label>
		</div>
		<label class="field">Keyword tag<input data-filter-input="keywordTag" value="${esc(f.keywordTag ?? '')}" placeholder="e.g. world/ukraine"/></label>
		<button class="small" id="clear-filters">Clear filters</button>
	</fieldset>`;

	$$('#drawer [data-path]').forEach((el) =>
		el.addEventListener('input', () => {
			const t = el.dataset.type;
			const v =
				t === 'bool'
					? el.checked
					: t === 'number'
						? el.value === ''
							? undefined
							: Number(el.value)
						: el.value;
			set(store.settings, el.dataset.path, v);
			const out = el.parentElement.querySelector('output');
			if (out) out.textContent = el.value;
			store.save();
		}),
	);
	$$('#drawer [data-ensemble]').forEach((el) =>
		el.addEventListener('change', () => {
			store.settings.ensemble = $$('#drawer [data-ensemble]')
				.filter((x) => x.checked)
				.map((x) => x.dataset.ensemble);
			store.save();
		}),
	);
	$$('#drawer [data-filter]').forEach((el) =>
		el.addEventListener('click', () => {
			const key = el.dataset.filter;
			const list = new Set(store.filters[key] ?? []);
			list.has(el.dataset.value)
				? list.delete(el.dataset.value)
				: list.add(el.dataset.value);
			store.filters[key] = [...list];
			el.classList.toggle('on');
			store.save();
		}),
	);
	$$('#drawer [data-filter-input]').forEach((el) =>
		el.addEventListener('change', () => {
			const key = el.dataset.filterInput;
			store.filters[key] =
				el.type === 'number'
					? el.value
						? Number(el.value)
						: undefined
					: el.value || undefined;
			store.save();
		}),
	);
	$('#reset-settings').onclick = () => {
		store.settings = structuredClone(state.config.defaults);
		store.save();
		drawer();
		toast('Settings reset');
	};
	$('#clear-filters').onclick = () => {
		store.filters = {};
		store.save();
		drawer();
	};
	$('#close-drawer').onclick = () => $('#drawer').classList.remove('open');
}

function filtersSummary() {
	const n = Object.keys(activeFilters()).length;
	const s = store.settings;
	const bits = [
		s.ensemble?.length > 1 ? `ensemble ×${s.ensemble.length}` : s.field,
		s.retrieval === 'radial' ? `radial ≥${s.minCosine}` : `k=${s.k}`,
		s.mmr?.enabled ? `MMR λ=${s.mmr.lambda}` : '',
		s.decay?.enabled ? `decay ${s.decay.halfLifeDays}d` : '',
		n
			? `<b style="color:var(--accent)">${n} filter${n > 1 ? 's' : ''}</b>`
			: '',
	].filter(Boolean);
	$('#filters-summary').innerHTML = bits.join(' · ');
}

async function boot() {
	try {
		state.config = await api('config');
	} catch (e) {
		$('#views').innerHTML =
			`<div class="error">Can't reach the demo server or OpenSearch: ${esc(e.message)}</div>`;
		return;
	}
	const c = state.config;
	store.settings = {
		...structuredClone(c.defaults),
		...(store.settings ?? {}),
	};
	$('#stage').textContent = c.stage;
	$('#stage').className = `badge stage-${c.stage}`;
	$('#conn').textContent =
		`${c.serverless ? 'AOSS' : 'OpenSearch'} · ${c.index} · Marengo ${c.model.dimension}d`;
	$('#conn').title = `${c.endpoint}\n${c.model.modelId} · ${c.model.spaceType}`;

	$('#tabs').innerHTML = views
		.map(
			(v) =>
				`<button data-view="${v.id}" title="${esc(v.hint ?? '')}">${v.title}</button>`,
		)
		.join('');
	$('#views').innerHTML = views
		.map((v) => `<section class="view" id="view-${v.id}"></section>`)
		.join('');
	views.forEach((v) => state.views.set(v.id, v));
	$$('#tabs button').forEach((b) => (b.onclick = () => go(b.dataset.view)));

	try {
		state.overview = await api('overview');
		$('#conn').textContent += ` · ${int(state.overview.total)} docs`;
	} catch (e) {
		console.warn('Overview failed', e);
	}
	drawer();
	filtersSummary();
	onSettingsChange(filtersSummary);
	$('#open-drawer').onclick = () => $('#drawer').classList.toggle('open');
	$('#dock-head').onclick = () => $('#dock').classList.toggle('open');
	document.addEventListener('keydown', (e) => {
		if (e.target.closest('input, textarea, select')) return;
		if (e.key === 'i') $('#dock').classList.toggle('open');
		if (e.key === 't') $('#drawer').classList.toggle('open');
		if (e.key === '/') {
			e.preventDefault();
			go('search');
			$('#view-search input.q')?.focus();
		}
		const n = Number(e.key);
		if (n >= 1 && n <= views.length) go(views[n - 1].id);
	});
	go(location.hash.slice(1) || 'search');
}

boot();
