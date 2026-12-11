import {
	$,
	api,
	busy,
	card,
	esc,
	fieldOptions,
	fmt,
	hydrateThumbs,
	inspect,
	int,
	kpi,
	ms,
	pct,
	shortField,
} from '../core.js';
import { diverging, heatmap, hist, line, matrix } from '../charts.js';

let el;

async function stats() {
	const out = $('.sout', el);
	const q = new URLSearchParams({
		field: $('.vfield', el).value,
		n: $('.vn', el).value,
		method: $('.vmethod', el).value,
		k: $('.vk', el).value,
	});
	await busy($('button.sgo', el), out, async () => {
		const r = await api(`vector-stats?${q}`);
		const sp = r.spectrum;
		const hb = r.hubness;
		out.innerHTML = `<div class="kpis">
			${kpi('Sample', int(r.n), `${r.sampleMethod} · ${r.dim} dims`)}
			${kpi('‖v‖', fmt(r.norms.mean, 4), `σ ${r.norms.std.toExponential(1)} · [${fmt(r.norms.min, 3)}, ${fmt(r.norms.max, 3)}]`)}
			${kpi('Anisotropy', fmt(r.pairwise.mean, 3), 'mean pairwise cosine')}
			${kpi('After centring', fmt(r.centredPairwise.mean, 3), `σ ${fmt(r.centredPairwise.std, 3)}`)}
			${kpi('NN cosine p50', fmt(r.nearestNeighbour.p50, 3), `min ${fmt(r.nearestNeighbour.min, 2)} · max ${fmt(r.nearestNeighbour.max, 2)}`)}
			${kpi(`Hubness (k=${hb.k})`, fmt(hb.skewness, 2), `skew of N<sub>k</sub> · max ${hb.maxOccurrence}`)}
			${kpi('Anti-hubs', pct(hb.antiHubShare), `${hb.antiHubs} never in any k-NN list`)}
			${kpi('Dims for 50/80/90%', `${sp.dimsFor50}/${sp.dimsFor80}/${sp.dimsFor90}`, 'PCA explained variance')}
			${kpi('Participation ratio', fmt(sp.participationRatio, 1), 'effective dimensionality (top 64 PCs)')}
		</div>
		<div class="grid cols-2 mt">
			<div class="panel"><h4>Pairwise cosine: raw <span style="color:#4fc3f7">■</span> vs mean-centred <span style="color:#ffe500">■</span></h4>
				${hist(r.pairwise.hist, {
					overlay:
						r.centredPairwise.hist.min === r.pairwise.hist.min
							? r.centredPairwise.hist
							: rebin(r.centredPairwise.hist, r.pairwise.hist),
					markers: [
						{
							x: r.pairwise.mean,
							label: `μ ${fmt(r.pairwise.mean, 2)}`,
							colour: '#4fc3f7',
						},
						{ x: 0, label: '0', colour: '#888' },
					],
				})}
				<p class="small muted">Random pairs aren't orthogonal: a shared mean direction lifts every cosine. Removing it (yellow) recovers an isotropic-looking distribution, which matters for thresholds like radial search.</p></div>
			<div class="panel"><h4>Nearest-neighbour cosine</h4>${hist(r.nearestNeighbour.hist, { colour: '#3ddc97', markers: [{ x: r.nearestNeighbour.p50, label: 'p50', colour: '#ffe500' }] })}
				<p class="small muted">Cosine to each sampled doc's closest other doc in the sample: near-duplicates and live-blog updates sit on the right.</p></div>
			<div class="panel"><h4>PCA spectrum</h4>${line(
				[
					{
						values: sp.cumulative,
						colour: '#ffe500',
						label: 'cumulative',
						dots: false,
					},
					{
						values: sp.explained.map((e) => e / sp.explained[0]),
						colour: '#4fc3f7',
						label: 'explained (scaled to PC1)',
						dots: true,
					},
				],
				{
					yMin: 0,
					yMax: 1,
					xLabels: [0, 15, 31, 47, 63]
						.filter((i) => i < sp.cumulative.length)
						.map((i) => ({ i, label: `PC${i + 1}` })),
				},
			)}<p class="small muted">PC1 explains ${pct(sp.explained[0])} of variance; top 64 PCs explain ${pct(sp.cumulative.at(-1))}.</p></div>
			<div class="panel"><h4>Hubness: k-occurrence N<sub>${hb.k}</sub></h4>${hist(hb.hist, { colour: '#ff9f43', digits: 0 })}
				<table class="mt">${hb.topHubs
					.slice(0, 6)
					.map(
						(h) =>
							`<tr data-id="${esc(h.doc.id)}"><td class="num">${h.count}</td><td><a href="https://www.theguardian.com/${esc(h.doc.id)}" target="_blank" rel="noreferrer">${esc(h.doc.headline)}</a> <span class="muted">${esc(h.doc.sectionId)}</span></td><td><button class="small ghost" data-act="vectors">⌗</button></td></tr>`,
					)
					.join('')}</table>
				<p class="small muted">Hubs appear in many docs' k-NN lists, so they surface for unrelated queries. Skew > 1 is a warning sign.</p></div>
			<div class="panel"><h4>Per-dimension mean (unit vectors)</h4><canvas class="heat dmean"></canvas><p class="small muted mono">max |μ<sub>i</sub>| ${fmt(Math.max(...r.dimensions.mean.map(Math.abs)), 4)} · 16×32 grid, blue − / yellow +</p></div>
			<div class="panel"><h4>Per-dimension std</h4><canvas class="heat dstd"></canvas><p class="small muted mono">σ range [${fmt(Math.min(...r.dimensions.std), 4)}, ${fmt(Math.max(...r.dimensions.std), 4)}] · uniform would be ${fmt(1 / Math.sqrt(r.dim), 4)}</p></div>
		</div>
		<div class="panel mt"><h4>Cross-field alignment: cos(field A, field B) for the same article vs a random other article</h4><table>
			<tr><th>A</th><th>B</th><th class="num">same p50</th><th class="num">same mean</th><th class="num">random mean</th><th class="num">margin</th><th style="width:40%"></th></tr>
			${r.alignment
				.map(
					(
						a,
					) => `<tr><td>${a.a}</td><td>${a.b}</td><td class="num">${fmt(a.same.p50, 3)}</td><td class="num">${fmt(a.same.mean, 3)}</td><td class="num">${fmt(a.random.mean, 3)}</td><td class="num">${fmt(a.same.mean - a.random.mean, 3)}</td>
				<td><div style="position:relative;height:10px;background:var(--panel-2);border-radius:3px"><div style="position:absolute;left:${a.random.mean * 100}%;width:${(a.same.mean - a.random.mean) * 100}%;height:100%;background:linear-gradient(90deg,#4fc3f7,#ffe500);border-radius:3px"></div></div></td></tr>`,
				)
				.join('')}</table></div>
		<p class="small muted">Computed in this process over ${int(r.n)} sampled vectors (${int((r.n * (r.n - 1)) / 2)} pairs) in ${ms(r.timings.total)}.</p>`;
		heatmap($('canvas.dmean', out), r.dimensions.mean);
		const sMean = r.dimensions.std.reduce((a, b) => a + b, 0) / r.dim;
		heatmap(
			$('canvas.dstd', out),
			r.dimensions.std.map((s) => s - sMean),
		);
		inspect([], { total: r.timings.total });
	});
}

// Overlay histograms need the same bins: re-bin by bucket midpoints
const rebin = (src, target) => {
	const counts = new Array(target.counts.length).fill(0);
	src.counts.forEach((c, i) => {
		const mid = src.min + (i + 0.5) * src.width;
		const j = Math.floor((mid - target.min) / target.width);
		if (j >= 0 && j < counts.length) counts[j] += c;
	});
	return { ...target, counts };
};

async function inspectArticle(id) {
	if (!id) return;
	$('.aid', el).value = id;
	const out = $('.aout', el);
	await busy($('button.ago', el), out, async () => {
		const a = await api(`article?id=${encodeURIComponent(id)}`);
		const fields = Object.keys(a.vectors);
		out.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1fr) 420px;align-items:start">${card({ ...a.doc, rank: '' })}
			<div class="panel"><h4>Field cosine</h4>${matrix(fields.map(shortField), a.fieldCosine.matrix, { lo: 0.3, hi: 1 })}</div></div>
			<div class="grid mt" style="grid-template-columns:repeat(${fields.length}, minmax(0,1fr))">${fields
				.map(
					(
						f,
					) => `<div class="panel"><h4>${esc(f)}</h4><canvas class="heat" data-f="${f}"></canvas>
					<div class="small mono muted" style="margin-top:6px">‖v‖ ${fmt(a.norms[f], 5)} · min ${fmt(Math.min(...a.vectors[f]), 3)} · max ${fmt(Math.max(...a.vectors[f]), 3)}</div></div>`,
				)
				.join('')}</div>
			${
				fields.length > 1
					? `<div class="panel mt"><h4>Difference: <select class="d1">${fields.map((f, i) => `<option ${i === 0 ? 'selected' : ''}>${f}</option>`).join('')}</select> − <select class="d2">${fields.map((f, i) => `<option ${i === fields.length - 1 ? 'selected' : ''}>${f}</option>`).join('')}</select></h4>
				<canvas class="heat diff" style="max-width:640px"></canvas><div class="small muted mono dtop"></div></div>`
					: ''
			}
			<div class="panel mt"><h4>Embedded text: body preview</h4><div class="small" style="white-space:pre-wrap;max-height:200px;overflow:auto">${esc(a.bodyText ?? '(none)')}</div></div>`;
		fields.forEach((f) =>
			heatmap($(`canvas[data-f="${f}"]`, out), a.vectors[f]),
		);
		const diff = () => {
			const [x, y] = [$('.d1', out).value, $('.d2', out).value];
			const d = a.vectors[x].map((v, i) => v - a.vectors[y][i]);
			heatmap($('canvas.diff', out), d);
			const top = d
				.map((v, i) => ({ i, v }))
				.sort((p, q) => Math.abs(q.v) - Math.abs(p.v))
				.slice(0, 8);
			$('.dtop', out).innerHTML =
				`‖Δ‖ ${fmt(Math.hypot(...d), 4)} · largest dims: ${top.map((t) => `<span style="color:rgb(${diverging(Math.sign(t.v)).join(',')})">d${t.i} ${t.v > 0 ? '+' : ''}${fmt(t.v, 3)}</span>`).join(' ')}`;
		};
		if (fields.length > 1) {
			$('.d1', out).onchange = diff;
			$('.d2', out).onchange = diff;
			diff();
		}
		hydrateThumbs(out);
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="panel"><div class="row"><h3 style="margin:0">Embedding space statistics</h3><span class="spacer"></span>
		<select class="vfield">${fieldOptions('headlineAndStandfirst')}</select>
		<label class="small muted">sample <input type="number" class="vn" value="600" min="20" max="1500" style="width:70px"/></label>
		<select class="vmethod"><option value="random">random</option><option value="latest">latest</option></select>
		<label class="small muted">k <input type="number" class="vk" value="10" min="1" max="50" style="width:55px"/></label>
		<button class="primary sgo">Analyse</button></div></div>
	<div class="sout mt"></div>
	<div class="panel mt"><div class="row"><h3 style="margin:0">Article vector inspector</h3><span class="spacer"></span>
		<input class="aid" placeholder="article id" style="width:420px"/><button class="ago">Inspect</button></div></div>
	<div class="aout mt"></div>`;
	$('button.sgo', el).onclick = stats;
	$('button.ago', el).onclick = () =>
		inspectArticle(
			$('.aid', el)
				.value.trim()
				.replace(/^https?:\/\/www\.theguardian\.com\//, ''),
		);
	$('.aid', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && $('button.ago', el).click(),
	);
	stats();
}

function show(params) {
	if (params.id) {
		inspectArticle(params.id).then(() =>
			$('.aout', el).scrollIntoView({ behavior: 'smooth' }),
		);
	}
}

export default {
	id: 'vectors',
	title: 'Vectors',
	hint: 'Anisotropy, hubness, spectrum, per-article vectors',
	mount,
	show,
};
