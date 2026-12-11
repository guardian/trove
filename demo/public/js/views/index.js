import {
	$,
	ago,
	api,
	busy,
	card,
	esc,
	fmt,
	hydrateThumbs,
	inspect,
	int,
	json,
	kpi,
	ms,
	pct,
	pillarHex,
	state,
} from '../core.js';
import { bars, columns, hist } from '../charts.js';

let el;

const day = (b) =>
	(b.key_as_string ?? new Date(b.key).toISOString()).slice(5, 10);
const hour = (b) =>
	(b.key_as_string ?? new Date(b.key).toISOString())
		.slice(5, 13)
		.replace('T', ' ') + 'h';

async function load() {
	const out = $('.out', el);
	await busy($('button.refresh', el), out, async () => {
		const o = await api('overview');
		state.overview = o;
		const cov = o.coverage;
		const lag = o.freshness.lagMinutes;
		const wc = o.wordCount ?? {};
		const indices = Array.isArray(o.indices) ? o.indices : undefined;
		const wcHist = o.wordCountHist.length
			? {
					min: o.wordCountHist[0].key,
					max: o.wordCountHist.at(-1).key + 250,
					width: 250,
					counts: densify(o.wordCountHist, 250),
				}
			: undefined;
		out.innerHTML = `<div class="kpis">
			${kpi('Documents', int(o.total), `${esc(o.index)}${o.serverless ? ' · AOSS' : ''}`)}
			${Object.entries(cov)
				.map(([f, n]) => kpi(`${f} vectors`, int(n), pct(n / (o.total || 1))))
				.join('')}
			${kpi('Vector bytes (raw)', `${fmt((Object.values(cov).reduce((a, b) => a + b, 0) * state.config.model.dimension * 4) / 2 ** 20, 1)} MiB`, `${state.config.model.dimension}d float32 × ${Object.keys(cov).length} fields`)}
			${kpi('Published', o.oldest ? `${o.oldest.slice(0, 10)}` : '–', `→ ${o.newest?.slice(0, 10) ?? '–'}`)}
			${kpi('Last stored', ago(o.lastStored), o.lastStored?.slice(0, 19).replace('T', ' '))}
			${kpi('Publish → indexed', lag.n ? `${fmt(lag.p50, 1)} min` : '–', lag.n ? `p95 ${fmt(lag.p95, 1)} min · ${lag.n}/${o.freshness.sampled} live` : 'no live docs in sample')}
			${kpi('Word count p50', int(Math.round(wc['50.0'] ?? 0)), `p95 ${int(Math.round(wc['95.0'] ?? 0))}`)}
			${kpi('Revisions', fmt(o.revisions?.avg, 1), `mean internalRevision · max ${int(o.revisions?.max)}`)}
			${kpi('Sections', o.sections.length >= 40 ? '40+' : o.sections.length, `${o.pillars.length} pillars`)}
		</div>
		<div class="grid cols-2 mt">
			<div class="panel"><h4>Published per day</h4>${columns(o.published.map((b) => ({ label: day(b), value: b.doc_count })))}</div>
			<div class="panel"><h4>Indexed per hour (storedAt)</h4>${columns(
				o.stored.map((b) => ({ label: hour(b), value: b.doc_count })),
				{ colour: '#4fc3f7' },
			)}</div>
			<div class="panel"><h4>Sections</h4>${bars(o.sections.slice(0, 25).map((b) => ({ label: b.key, value: b.doc_count })))}</div>
			<div class="stack">
				<div class="panel"><h4>Pillars</h4>${bars(o.pillars.map((b) => ({ label: b.key, value: b.doc_count, colour: pillarHex(b.key) })))}</div>
				<div class="panel"><h4>Tone</h4>${bars(
					o.tones
						.slice(0, 10)
						.map((b) => ({
							label: b.key.replace('tone/', ''),
							value: b.doc_count,
						})),
					{ colour: '#c792ea' },
				)}</div>
				<div class="panel"><h4>Word count</h4>${hist(wcHist, { digits: 0, colour: '#3ddc97', markers: wc['50.0'] ? [{ x: wc['50.0'], label: 'p50', colour: '#ffe500' }] : [] })}</div>
			</div>
			<div class="panel"><h4>Top keyword tags</h4>${bars(
				o.keywords
					.slice(0, 25)
					.map((b) => ({ label: b.key, value: b.doc_count })),
				{ colour: '#ff9f43', labelWidth: 230 },
			)}</div>
			<div class="panel"><h4>Latest indexed</h4><div class="results">${o.latest
				.slice(0, 10)
				.map((d, i) =>
					card(
						{ ...d, rank: i + 1 },
						{
							compact: true,
							actions: false,
							extra: `<span class="mono">stored ${ago(d.storedAt)}</span>`,
						},
					),
				)
				.join('')}</div></div>
		</div>
		<div class="grid cols-2 mt">
			<div class="panel"><h4>Indices (_cat/indices)</h4>${
				indices
					? `<table><tr><th>index</th><th class="num">docs</th><th class="num">deleted</th><th class="num">size</th><th>health</th></tr>${indices
							.map(
								(i) =>
									`<tr><td class="mono">${esc(i.index)}</td><td class="num">${int(Number(i['docs.count']))}</td><td class="num">${int(Number(i['docs.deleted']))}</td><td class="num">${fmt(Number(i['store.size']) / 2 ** 20, 1)} MiB</td><td>${esc(i.health)}</td></tr>`,
							)
							.join('')}</table>`
					: `<div class="muted small">Unavailable: ${esc(o.indices?.error ?? '')}</div>`
			}</div>
			<div class="panel"><h4>Mapping</h4><details><summary class="small muted">Show (vectors abbreviated)</summary><pre class="json">${json(o.mapping)}</pre></details></div>
		</div>
		<p class="small muted">Overview built in ${ms(o.timings.total)}; aggregation took ${ms(o.timings.aggTook)}.</p>`;
		hydrateThumbs(out);
		inspect([], { total: o.timings.total });
	});
}

const densify = (buckets, width) => {
	const start = buckets[0].key;
	const n = Math.round((buckets.at(-1).key - start) / width) + 1;
	const counts = new Array(n).fill(0);
	buckets.forEach(
		(b) => (counts[Math.round((b.key - start) / width)] = b.doc_count),
	);
	return counts;
};

function mount(root) {
	el = root;
	el.innerHTML = `<div class="row" style="margin-bottom:12px"><h2 style="margin:0">Index</h2><span class="spacer"></span><button class="refresh">↻ Refresh</button></div><div class="out"></div>`;
	$('button.refresh', el).onclick = load;
	load();
}

export default {
	id: 'index',
	title: 'Index',
	hint: 'What is in the index, and how fresh it is',
	mount,
};
