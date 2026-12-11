import {
	$,
	activeFilters,
	api,
	busy,
	card,
	esc,
	fmt,
	hydrateThumbs,
	inspect,
	ms,
	shortField,
	store,
	toast,
} from '../core.js';
import { matrix } from '../charts.js';

let el;
let current;

const toId = (s) =>
	s
		.trim()
		.replace(/^https?:\/\/(www\.)?theguardian\.com\//, '')
		.replace(/[?#].*$/, '');

async function run(id) {
	current = id;
	$('input.sid', el).value = id;
	const out = $('.out', el);
	await busy($('button.go', el), out, async () => {
		const r = await api('similar', {
			id,
			settings: store.settings,
			filters: activeFilters(),
			excludeSameSection: $('.xsec', el).checked,
		});
		const src = r.source;
		const fields = r.perField.map((p) => p.field);
		out.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1fr) 420px;align-items:start">
			<div>${card({ ...src, rank: '★' })}</div>
			<div class="panel"><h4>Field-to-field cosine (this article)</h4>${matrix(src.fieldCosine.fields.map(shortField), src.fieldCosine.matrix, { lo: 0.3, hi: 1 })}
			<div class="small muted mono" style="margin-top:6px">‖v‖: ${Object.entries(
				src.norms,
			)
				.map(([f, n]) => `${shortField(f)} ${fmt(n, 4)}`)
				.join(' · ')}</div></div>
		</div>
		<div class="grid mt" style="grid-template-columns:repeat(${fields.length + 1}, minmax(0,1fr))">
			${r.perField
				.map(
					(p) =>
						`<div><h4 class="muted small" style="text-transform:uppercase">via ${esc(p.field)}</h4><div class="results">${p.results
							.map((x) => card(x, { compact: true, actions: false, extra: '' }))
							.join('')}</div></div>`,
				)
				.join('')}
			<div><h4 class="small" style="text-transform:uppercase;color:var(--accent)">Fused (RRF)</h4><div class="results">${r.fused
				.map((x) =>
					card(x, {
						compact: true,
						actions: false,
						extra: `<span class="mono">${Object.entries(x.fieldRanks)
							.map(([f, rank]) => `${shortField(f)}#${rank}`)
							.join(' ')}</span>`,
					}),
				)
				.join('')}</div></div>
		</div>
		<div class="panel mt"><h4>Do the fields agree?</h4><table><tr><th>Field A</th><th>Field B</th><th class="num">Jaccard@${store.settings.size}</th><th class="num">RBO</th></tr>
		${r.agreement.map((a) => `<tr><td>${a.a}</td><td>${a.b}</td><td class="num">${fmt(a.jaccard, 2)}</td><td class="num">${fmt(a.rbo, 2)}</td></tr>`).join('')}</table>
		<p class="small muted">Each column is a k-NN query using one of the article's <i>stored</i> vectors, so no Bedrock call is needed. Total ${ms(r.timings.total)}.</p></div>`;
		// Clicking a neighbour pivots to it, so the audience can walk the graph
		out.querySelectorAll('.card.compact').forEach((c) => {
			c.style.cursor = 'pointer';
			c.addEventListener('click', (e) => {
				if (e.target.closest('a')) return;
				run(c.dataset.id);
			});
		});
		hydrateThumbs(out);
		inspect(r.traces, { total: r.timings.total });
	});
}

async function random() {
	const [doc] = await api(`random?n=1&field=bodyTextPreview`);
	if (doc) run(doc.id);
	else toast('No articles');
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero"><div class="searchbar">
		<input class="q sid" placeholder="Article id or theguardian.com URL"/>
		<button class="go primary">More like this</button><button class="rnd">🎲 Random</button></div>
		<div class="row small"><label class="check"><input type="checkbox" class="xsec"/> Exclude the article's own section (find cross-section connections)</label>
		<span class="muted">Click any neighbour to hop to it.</span></div></div>
		<div class="out"><div class="empty">Pick an article: neighbours by headline, standfirst, both, and body preview, and an RRF fusion of all four.</div></div>`;
	$('button.go', el).onclick = () => run(toId($('input.sid', el).value));
	$('input.sid', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && run(toId(e.target.value)),
	);
	$('button.rnd', el).onclick = random;
	$('.xsec', el).onchange = () => current && run(current);
}

function show(params) {
	if (params.id) run(params.id);
}

export default {
	id: 'similar',
	title: 'Like this',
	hint: 'Per-field neighbours of an article',
	mount,
	show,
};
