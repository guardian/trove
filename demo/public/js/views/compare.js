import {
	$,
	$$,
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
	state,
	store,
	toast,
	toId,
} from '../core.js';
import { matrix } from '../charts.js';
import { filterPanel, onFiltersChange } from '../filters.js';

const presets = [
	'kids glued to their phones',
	'Trump',
	'interest rates',
	'sad news from the world of music',
	'Champions League',
	'AI',
];
const cols = [
	{ key: 'semantic', title: 'Semantic (k-NN)', colour: '#0077b6' },
	{ key: 'hybrid', title: 'Hybrid', colour: '#e6a800' },
	{ key: 'lexical', title: 'Keyword (BM25)', colour: '#ff7f0f' },
];
let el;
let ran = false;
let debounce;
let fieldsArticle;

async function run() {
	const text = $('input.cq', el).value.trim();
	if (!text) return;
	ran = true;
	state.lastQuery = text;
	const out = $('.out', el);
	await busy($('button.go', el), out, async () => {
		const r = await api('compare', {
			text,
			settings: store.settings,
			filters: activeFilters(),
		});
		const pair = (a, b) =>
			r.overlap.find(
				(o) => (o.a === a && o.b === b) || (o.a === b && o.b === a),
			);
		out.innerHTML = `<div class="panel" style="margin-bottom:16px"><div class="row mono small">
			${r.overlap.map((o) => `<span><b>${o.a} ↔ ${o.b}</b> Jaccard ${fmt(o.jaccard, 2)} · RBO ${fmt(o.rbo, 2)}</span>`).join('<span class="muted">|</span>')}
			<span class="spacer"></span><span class="muted">lines link the same article across columns</span></div></div>
			<div class="compare"><svg class="links"></svg>${cols
				.map((c) => {
					const res = r[c.key];
					return `<div class="col" data-col="${c.key}"><h3><span style="color:${c.colour}">${c.title}</span><span class="muted mono small">${ms(res.timings.total)}</span></h3>
					<div class="results">${res.results.map((x) => card(x, { compact: true, actions: false })).join('') || '<div class="empty">No results</div>'}</div></div>`;
				})
				.join('')}</div>
			<p class="small muted">Semantic ∩ keyword: <b>${fmt(pair('semantic', 'lexical').jaccard * 100, 0)}%</b> of results shared. RBO weights agreement at the top of the lists more heavily (p = 0.9).</p>`;
		hydrateThumbs(out);
		requestAnimationFrame(() => drawLinks(out));
		inspect([...r.semantic.traces, ...r.hybrid.traces, ...r.lexical.traces], {
			embed: r.semantic.timings.embed,
			cached: r.semantic.embed?.cached,
			total: r.semantic.timings.total,
		});
	});
}

/** How the embedded fields of one article relate: to each other, and in the neighbours each one finds. */
async function runFields(id) {
	if (!id) return;
	fieldsArticle = id;
	$('input.fid', el).value = id;
	const out = $('.fout', el);
	await busy($('button.fgo', el), out, async () => {
		const r = await api('similar', {
			id,
			settings: store.settings,
			filters: activeFilters(),
		});
		const src = r.source;
		out.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1fr) 420px;align-items:start">
			<div>${card({ ...src, rank: '★' }, { actions: false })}</div>
			<div class="panel"><h4>Field-to-field cosine (this article)</h4>${matrix(src.fieldCosine.fields.map(shortField), src.fieldCosine.matrix, { lo: 0.3, hi: 1 })}
			<div class="small muted mono" style="margin-top:6px">‖v‖: ${Object.entries(
				src.norms,
			)
				.map(([f, n]) => `${shortField(f)} ${fmt(n, 4)}`)
				.join(' · ')}</div></div>
		</div>
		<div class="panel mt"><h4>Do the fields agree?</h4><table><tr><th>Field A</th><th>Field B</th><th class="num">Jaccard@${store.settings.size}</th><th class="num">RBO</th></tr>
		${r.agreement.map((a) => `<tr><td>${a.a}</td><td>${a.b}</td><td class="num">${fmt(a.jaccard, 2)}</td><td class="num">${fmt(a.rbo, 2)}</td></tr>`).join('')}</table>
		<p class="small muted">Each field's neighbours come from a k-NN query with the article's <i>stored</i> vector for that field, so no Bedrock call is needed. Total ${ms(r.timings.total)}.</p></div>`;
		hydrateThumbs(out);
		inspect(r.traces, { total: r.timings.total });
	});
}

async function randomFields() {
	const [doc] = await api('random?n=1&field=bodyTextPreview');
	if (doc) runFields(doc.id);
	else toast('No articles');
}

function drawLinks(out) {
	const wrap = $('.compare', out);
	const svg = $('svg.links', wrap);
	const box = wrap.getBoundingClientRect();
	const pos = (colKey) =>
		new Map(
			$$(`[data-col="${colKey}"] .card`, wrap).map((c) => {
				const r = c.getBoundingClientRect();
				return [
					c.dataset.id,
					{
						l: r.left - box.left,
						r: r.right - box.left,
						y: r.top - box.top + r.height / 2,
					},
				];
			}),
		);
	const [a, b, c] = cols.map((x) => pos(x.key));
	const link = (from, to, colour) =>
		[...from.entries()]
			.filter(([id]) => to.has(id))
			.map(([id, p]) => {
				const q = to.get(id);
				const mx = (p.r + q.l) / 2;
				return `<path d="M${p.r},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.l},${q.y}" stroke="${colour}" stroke-width="1.5" fill="none" opacity="0.65"><title>${esc(id)}</title></path>`;
			})
			.join('');
	svg.innerHTML = link(a, b, '#0077b6') + link(b, c, '#ff7f0f');
	$$('.card', wrap).forEach((cardEl) => {
		cardEl.onmouseenter = () =>
			$$(`.card[data-id="${CSS.escape(cardEl.dataset.id)}"]`, wrap).forEach(
				(x) => x.classList.add('hl'),
			);
		cardEl.onmouseleave = () =>
			$$('.card.hl', wrap).forEach((x) => x.classList.remove('hl'));
	});
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero"><div class="searchbar">
		<input class="q cq" placeholder="Compare semantic, hybrid and keyword retrieval for the same query"/>
		<button class="primary go">Compare</button></div>
		<div class="chips">${presets.map((p) => `<span class="chip">${esc(p)}</span>`).join('')}</div>
		<div class="filter-slot"></div></div>
		<div class="out"><div class="empty">Same query, same filters, three retrieval strategies. Hybrid uses the fusion settings in ⚙ Tuning.</div></div>
		<h3 class="mt">Embedding fields for one article</h3>
		<div class="searchbar">
			<input class="q fid" placeholder="Article id or theguardian.com URL"/>
			<button class="primary fgo">Compare fields</button><button class="frnd">🎲 Random</button></div>
		<div class="fout mt"><div class="empty">How similar are an article's headline, standfirst, both and body preview vectors, and do they find the same neighbours?</div></div>`;
	filterPanel($('.filter-slot', el), { id: 'compare' });
	onFiltersChange(() => {
		if (state.current !== 'compare') return;
		clearTimeout(debounce);
		debounce = setTimeout(() => {
			if (ran) run();
			if (fieldsArticle) runFields(fieldsArticle);
		}, 350);
	});
	$('button.fgo', el).onclick = () => runFields(toId($('input.fid', el).value));
	$('input.fid', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && runFields(toId(e.target.value)),
	);
	$('button.frnd', el).onclick = randomFields;
	$('button.go', el).onclick = run;
	$('input.cq', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && run(),
	);
	$$('.chip', el).forEach(
		(c) =>
			(c.onclick = () => {
				$('input.cq', el).value = c.textContent;
				run();
			}),
	);
	window.addEventListener(
		'resize',
		() => $('.compare', el) && drawLinks($('.out', el)),
	);
}

function show(params) {
	if (params.text) {
		$('input.cq', el).value = params.text;
		run();
	}
}

export default {
	id: 'compare',
	title: 'Compare',
	hint: 'Semantic vs hybrid vs keyword, side by side',
	mount,
	show,
};
