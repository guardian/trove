import { $, api, busy, esc, inspect, json, ms, state } from '../core.js';

const field = () => `${state.config.defaults.field}.embeddings.marengo_3_0`;

const templates = {
	'k-NN with $embed': () => ({
		size: 10,
		_source: ['headline.value', 'sectionId', 'webPublicationDate'],
		query: {
			knn: {
				[field()]: { vector: { $embed: 'rising cost of living' }, k: 10 },
			},
		},
	}),
	'Filtered k-NN': () => ({
		size: 10,
		_source: ['headline.value', 'sectionId'],
		query: {
			knn: {
				[field()]: {
					vector: { $embed: 'a great comeback' },
					k: 10,
					filter: {
						bool: { filter: [{ terms: { pillarId: ['pillar/sport'] } }] },
					},
				},
			},
		},
	}),
	'Radial (min_score)': () => ({
		size: 50,
		_source: ['headline.value', 'sectionId'],
		query: {
			knn: {
				[field()]: { vector: { $embed: 'climate change' }, min_score: 0.7 },
			},
		},
	}),
	'Neighbours of an article ($vectorOf)': () => ({
		size: 10,
		_source: ['headline.value', 'sectionId'],
		query: {
			knn: {
				'bodyTextPreview.embeddings.marengo_3_0': {
					vector: {
						$vectorOf: {
							id:
								state.overview?.latest?.[0]?.id ?? 'world/2026/dec/10/example',
							field: 'bodyTextPreview',
						},
					},
					k: 10,
				},
			},
		},
	}),
	'Bool: k-NN should + BM25 should': () => ({
		size: 10,
		_source: ['headline.value', 'sectionId'],
		query: {
			bool: {
				should: [
					{ knn: { [field()]: { vector: { $embed: 'Trump' }, k: 50 } } },
					{
						multi_match: {
							query: 'Trump',
							fields: ['headline.value^3', 'standfirst.value'],
						},
					},
				],
			},
		},
	}),
	'Section terms agg': () => ({
		size: 0,
		aggs: { sections: { terms: { field: 'sectionId', size: 20 } } },
	}),
	'Explain a BM25 hit': () => ({
		size: 1,
		explain: true,
		_source: ['headline.value'],
		query: { match: { 'headline.value': 'football' } },
	}),
};

let el;

async function run() {
	const out = $('.cout', el);
	let body;
	try {
		body = JSON.parse($('textarea.code', el).value);
	} catch (e) {
		out.innerHTML = `<div class="error">Invalid JSON: ${esc(e.message)}</div>`;
		return;
	}
	await busy($('button.go', el), out, async () => {
		const r = await api('raw', { body });
		const hits = r.response?.hits?.hits ?? [];
		out.innerHTML = `<div class="row small mono"><span>took ${ms(r.tookMs)}</span><span>rtt ${ms(r.rttMs)}</span><span>total ${ms(r.timings.total)}</span>
			<span>${r.response?.hits?.total?.value ?? hits.length} hits</span>${r.expansions.length ? `<span class="muted">expanded: ${esc(r.expansions.join(', '))}</span>` : ''}</div>
			${
				hits.length
					? `<table class="mt"><tr><th class="num">score</th><th class="num">cos*</th><th>headline</th><th>section</th></tr>${hits
							.map(
								(h) =>
									`<tr><td class="num">${h._score?.toFixed?.(4) ?? '–'}</td><td class="num">${h._score ? (2 * h._score - 1).toFixed(3) : '–'}</td><td>${esc(h._source?.headline?.value ?? h._id)}</td><td>${esc(h._source?.sectionId ?? '')}</td></tr>`,
							)
							.join(
								'',
							)}</table><p class="small muted">*cos = 2·score − 1, valid for cosinesimil k-NN scores only</p>`
					: ''
			}
			<pre class="json mt">${json(r.response)}</pre>`;
		inspect(
			[
				{
					label: 'Raw console',
					request: r.request,
					tookMs: r.tookMs,
					rttMs: r.rttMs,
					hits: hits.length,
					total: r.response?.hits?.total?.value,
				},
			],
			{ total: r.timings.total },
		);
	});
}

/** Request bodies in traces have their vectors abbreviated, so swap them for an $embed macro to make them runnable. */
const runnable = (v) => {
	if (typeof v === 'string' && /^\[.*dims\]$/.test(v))
		return { $embed: state.lastQuery || 'edit me' };
	if (Array.isArray(v)) return v.map(runnable);
	if (v && typeof v === 'object')
		return Object.fromEntries(
			Object.entries(v).map(([k, x]) => [k, runnable(x)]),
		);
	return v;
};

function mount(root) {
	el = root;
	el.innerHTML = `<div class="grid cols-2" style="align-items:start">
		<div class="panel"><div class="row" style="margin-bottom:8px"><h3 style="margin:0">POST /${esc(state.config.index)}/_search</h3><span class="spacer"></span>
			<select class="tpl"><option value="">Templates…</option>${Object.keys(templates)
				.map((t) => `<option>${esc(t)}</option>`)
				.join('')}</select>
			<button class="primary go">Run ⌘↵</button></div>
			<textarea class="code" spellcheck="false"></textarea>
			<p class="small muted">Macros: <code>{"$embed": "text"}</code> → the Marengo vector for that text; <code>{"$vectorOf": {"id": "…", "field": "headline"}}</code> → a stored vector. Read-only: only <code>_search</code> is called.</p></div>
		<div class="panel cout"><div class="muted small">Response appears here.</div></div></div>`;
	const ta = $('textarea.code', el);
	ta.value = JSON.stringify(templates['k-NN with $embed'](), null, 2);
	ta.addEventListener('keydown', (e) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run();
		if (e.key === 'Tab') {
			e.preventDefault();
			ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
		}
	});
	$('.tpl', el).onchange = (e) => {
		if (templates[e.target.value])
			ta.value = JSON.stringify(templates[e.target.value](), null, 2);
		e.target.value = '';
	};
	$('button.go', el).onclick = run;
}

function show(params) {
	if (params.body)
		$('textarea.code', el).value = JSON.stringify(
			runnable(params.body),
			null,
			2,
		);
}

export default {
	id: 'console',
	title: 'Console',
	hint: 'Raw query DSL with embedding macros',
	mount,
	show,
};
