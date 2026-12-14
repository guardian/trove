import {
	$,
	$$,
	activeFilters,
	api,
	busy,
	card,
	esc,
	fmt,
	go,
	hydrateThumbs,
	inspect,
	kpi,
	ms,
	onSettingsChange,
	readImageFile,
	shortField,
	state,
	store,
	waterfall,
} from '../core.js';
import { bars, heatmap } from '../charts.js';
import { filterPanel } from '../filters.js';

const examples = [
	{ label: 'feeling poorly this winter', text: 'feeling poorly this winter' },
	{ label: 'kids glued to their phones', text: 'kids glued to their phones' },
	{ label: 'people we lost recently', text: 'people we lost recently' },
	{
		label: 'the price of borrowing money',
		text: 'the price of borrowing money',
	},
	{ label: 'the planet is overheating', text: 'the planet is overheating' },
	{ label: 'presents that last', text: 'presents that last for years' },
	{
		label: '🇫🇷 élection présidentielle en Amérique du Sud',
		text: 'élection présidentielle en Amérique du Sud',
	},
	{
		label: '🇪🇸 piratas informáticos',
		text: 'piratas informáticos atacan empresas',
	},
	{ label: 'cosy evenings', text: 'something cosy for a cold evening' },
];

let el;
let mode = 'semantic';
let image; // { dataUrl } | { url }
let lastRun;
let debounce;

const setImage = (img) => {
	image = img;
	const dz = $('.dropzone', el);
	dz.style.backgroundImage = img ? `url("${img.dataUrl ?? img.url}")` : '';
	dz.innerHTML = img
		? '<button class="clear" title="Remove image">✕</button>'
		: '◫';
	dz.title = img
		? 'Image query (combined with text if present)'
		: 'Drop, paste or click to search by image';
	$('.dropzone .clear', el)?.addEventListener('click', (e) => {
		e.stopPropagation();
		setImage(undefined);
	});
};

async function run() {
	const text = $('input.q', el).value.trim();
	// A Guardian article URL: show its neighbours rather than searching for the URL
	const articleUrl = text.match(
		/^https?:\/\/www\.theguardian\.com\/(.+?)(\?|#|$)/,
	);
	if (articleUrl) return go('similar', { id: articleUrl[1] });
	if (/^https?:\/\/(i|media)\.guim\.co\.uk\//.test(text)) {
		setImage({ url: text });
		$('input.q', el).value = '';
		return run();
	}
	if (!text && !image) return;
	if (mode === 'lexical' && !text) return toastMode();
	state.lastQuery = text;
	const out = $('.out', el);
	const body = {
		mode: image && mode === 'lexical' ? 'semantic' : mode,
		text: text || undefined,
		image: image?.dataUrl,
		imageUrl: image?.url,
		settings: store.settings,
		filters: activeFilters(),
	};
	lastRun = body;
	await busy($('button.go', el), out, async () => {
		const r = await api('search', body);
		render(r, body);
	});
}

const toastMode = () =>
	($('.out', el).innerHTML =
		'<div class="empty">Keyword search needs text</div>');

function render(r, body) {
	const out = $('.out', el);
	const t = r.timings;
	const embedLabel = r.embed
		? `${r.embed.type}${r.embed.cached ? ' · cached' : ''}`
		: 'none';
	let at = 0;
	const rows = [];
	if (t.embed !== undefined) {
		rows.push({
			label: `embed (${r.embed.type})`,
			ms: t.embed,
			start: 0,
			colour: 'var(--accent)',
		});
		at += t.embed;
	}
	rows.push({
		label: 'OpenSearch rtt',
		ms: t.opensearch,
		start: at,
		colour: 'var(--accent-2)',
	});
	rows.push({
		label: '  ↳ server took',
		ms: t.opensearchServer,
		start: at,
		colour: '#2f7fa6',
	});
	at += t.opensearch;
	if (t.fetchVectors) {
		rows.push({
			label: 'fetch vectors',
			ms: t.fetchVectors,
			start: at,
			colour: '#c792ea',
		});
		at += t.fetchVectors;
	}
	rows.push({
		label: 'fuse + rerank',
		ms: Math.max(0.05, t.rerank),
		start: at,
		colour: 'var(--good)',
	});
	rows.push({ label: 'total', ms: t.total, start: 0, colour: '#555' });

	const s = r.settings;
	const fields =
		s.ensemble.length > 1 ? s.ensemble.map(shortField).join(' + ') : s.field;
	const cosines = r.results.filter((x) => x.cosine !== undefined);
	out.innerHTML = `<div class="layout-results">
		<div class="results">${
			r.results.length
				? r.results.map((x) => card(x)).join('')
				: `<div class="empty">No results${s.retrieval === 'radial' ? ` above cosine ${s.minCosine}` : ''}${Object.keys(body.filters).length ? ' with these filters' : ''}</div>`
		}</div>
		<div class="stack">
			<div class="panel"><div class="kpis">
				${kpi('Results', r.results.length, `${r.mode}${body.image || body.imageUrl ? ' · image' : ''}`)}
				${kpi('Total', ms(t.total), `server took ${ms(t.opensearchServer)}`)}
				${kpi('Embed', ms(t.embed), embedLabel)}
				${kpi('Diversity', r.diversity.distinctSections, `sections · mean pair cos ${fmt(r.diversity.meanPairwiseCosine, 2)}`)}
			</div></div>
			<div class="panel"><h4>Latency waterfall</h4>${waterfall(rows)}</div>
			${
				r.queryVector
					? `<div class="panel"><h4>Query vector</h4>
				<canvas class="heat qv"></canvas>
				<div class="small muted mono mt" style="margin-top:6px">${r.queryVector.length} dims · ‖q‖ = ${fmt(r.embed?.norm, 4)} · ${esc(fields)} · ${state.config.model.spaceType}</div></div>`
					: ''
			}
			${
				cosines.length
					? `<div class="panel"><h4>Cosine by rank</h4>${bars(
							cosines.map((x) => ({
								label: `#${x.rank} ${x.headline.slice(0, 26)}`,
								value: x.cosine,
								colour: x.cosine > 0.5 ? '#ffe500' : '#4fc3f7',
							})),
							{
								width: 330,
								max: Math.max(...cosines.map((x) => x.cosine), 0.01),
								format: (v) => fmt(v, 3),
								labelWidth: 175,
							},
						)}</div>`
					: ''
			}
			<div class="panel small"><h4>Pipeline</h4><div class="mono muted">
				${esc(r.mode)} · ${esc(fields)} · ${s.retrieval === 'radial' ? `radial cos ≥ ${s.minCosine}` : `k=${s.k}`} · ${esc(s.filterMode)} filter
				${r.mode === 'hybrid' || s.ensemble.length > 1 ? `<br>fusion ${s.fusion}${s.fusion === 'rrf' ? ` k=${s.rrfK}` : ''} · α=${s.alpha}` : ''}
				${s.mmr.enabled ? `<br>MMR λ=${s.mmr.lambda} over ${s.candidates} candidates` : ''}
				${s.decay.enabled ? `<br>decay half-life ${s.decay.halfLifeDays}d · weight ${s.decay.weight}` : ''}
				${s.efSearch ? `<br>ef_search=${s.efSearch}` : ''}
				<br>${r.traces.length} OpenSearch request${r.traces.length === 1 ? '' : 's'} — press <b>i</b></div></div>
		</div></div>`;
	if (r.queryVector) heatmap($('canvas.qv', out), r.queryVector);
	hydrateThumbs(out);
	inspect(r.traces, {
		embed: t.embed,
		cached: r.embed?.cached,
		total: t.total,
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero">
		<div class="searchbar">
			<input class="q" placeholder="Search by meaning… try a vague description, another language, or drop an image →" autofocus/>
			<div class="dropzone" tabindex="0">◫</div>
			<input type="file" accept="image/*" hidden/>
			<button class="primary go">Search</button>
		</div>
		<div class="row">
			<div class="segmented">${['semantic', 'hybrid', 'lexical']
				.map(
					(m) =>
						`<button data-mode="${m}" class="${m === mode ? 'on' : ''}">${{ semantic: 'Semantic', hybrid: 'Hybrid', lexical: 'Keyword (BM25)' }[m]}</button>`,
				)
				.join('')}</div>
			<label class="check small"><input type="checkbox" class="instant"/> search as you type</label>
			<span class="spacer"></span>
			<span class="small muted">Paste an article URL for “more like this”, or a Guardian image URL to search by image</span>
		</div>
		<div class="chips">${examples.map((x, i) => `<span class="chip" data-ex="${i}">${esc(x.label)}</span>`).join('')}</div>
		<div class="filter-slot"></div>
	</div><div class="out"><div class="empty">Every query is embedded by Marengo 3.0 (Bedrock), then searched with k-NN in OpenSearch.<br>Open <b>⚙ Tuning</b> (t) to change the retrieval pipeline, and the <b>Inspector</b> (i) to see every request.</div></div>`;

	filterPanel($('.filter-slot', el), { id: 'search' });
	const q = $('input.q', el);
	const file = $('input[type=file]', el);
	const dz = $('.dropzone', el);
	$('button.go', el).onclick = run;
	q.addEventListener('keydown', (e) => e.key === 'Enter' && run());
	q.addEventListener('input', () => {
		if (!$('.instant', el).checked) return;
		clearTimeout(debounce);
		debounce = setTimeout(run, 450);
	});
	$$('[data-mode]', el).forEach(
		(b) =>
			(b.onclick = () => {
				mode = b.dataset.mode;
				$$('[data-mode]', el).forEach((x) => x.classList.toggle('on', x === b));
				run();
			}),
	);
	$$('[data-ex]', el).forEach(
		(c) =>
			(c.onclick = () => {
				q.value = examples[Number(c.dataset.ex)].text;
				run();
			}),
	);
	dz.onclick = () => file.click();
	file.onchange = async () => {
		if (file.files[0]) {
			setImage({ dataUrl: await readImageFile(file.files[0]) });
			run();
		}
	};
	const onDrop = async (e) => {
		e.preventDefault();
		dz.classList.remove('over');
		const f = [...(e.dataTransfer?.files ?? [])].find((x) =>
			x.type.startsWith('image/'),
		);
		if (f) {
			setImage({ dataUrl: await readImageFile(f) });
			return run();
		}
		// Images dragged from another page come through as URLs
		const url =
			e.dataTransfer?.getData('text/uri-list') ||
			e.dataTransfer?.getData('text/plain');
		if (url) {
			setImage({ url: url.trim() });
			run();
		}
	};
	$('.hero', el).addEventListener('dragover', (e) => {
		e.preventDefault();
		dz.classList.add('over');
	});
	$('.hero', el).addEventListener('dragleave', () =>
		dz.classList.remove('over'),
	);
	$('.hero', el).addEventListener('drop', onDrop);
	q.addEventListener('paste', async (e) => {
		const f = [...(e.clipboardData?.files ?? [])].find((x) =>
			x.type.startsWith('image/'),
		);
		if (f) {
			e.preventDefault();
			setImage({ dataUrl: await readImageFile(f) });
			run();
		}
	});
	// Live tuning: re-run the last query whenever a knob changes
	onSettingsChange(() => {
		if (state.current !== 'search' || !lastRun) return;
		clearTimeout(debounce);
		debounce = setTimeout(run, 350);
	});
}

function show(params) {
	if (params.imageUrl) setImage({ url: params.imageUrl });
	if (params.text !== undefined) $('input.q', el).value = params.text;
	if (params.run) run();
	else $('input.q', el).focus();
}

export default {
	id: 'search',
	title: 'Search',
	hint: 'Semantic, hybrid, keyword and image search',
	mount,
	show,
};
