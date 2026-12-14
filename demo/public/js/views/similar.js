import {
	$,
	activeFilters,
	api,
	busy,
	card,
	errorBox,
	esc,
	fmt,
	hydrateThumbs,
	inspect,
	ms,
	shortField,
	state,
	store,
	toast,
} from '../core.js';
import { filterPanel, onFiltersChange } from '../filters.js';
import { matrix } from '../charts.js';

let el;
let current;

const toId = (s) =>
	s
		.trim()
		.replace(/^https?:\/\/(www\.)?theguardian\.com\//, '')
		.replace(/[?#].*$/, '');

const fusedKey = 'fused';
let side = 'headlineAndStandfirst';

const jaccard = (a, b) => {
	const sa = new Set(a);
	const union = new Set([...a, ...b]).size;
	return union ? b.filter((x) => sa.has(x)).length / union : 0;
};

const mean = (xs) =>
	xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined;

const sourceLabels = {
	'more-on-this-story': 'Story package',
	series: 'Series',
	'related-content': 'Popular in tag',
	'related-stories': 'CAPI related',
	none: 'Nothing shown',
};

const troveList = (r, field) =>
	field === fusedKey
		? r.fused
		: (r.perField.find((p) => p.field === field)?.results ?? []);

/** The left column: what theguardian.com shows under the article. */
function guardianColumn(g, field, troveRanks) {
	if (g.error)
		return `<div><h4 class="small" style="text-transform:uppercase">On theguardian.com</h4>${errorBox(new Error(g.error))}</div>`;
	const cards = g.results.map((x) => {
		const trove = troveRanks.get(x.id);
		return card(
			{ ...x, cosine: field === fusedKey ? undefined : x.cosines[field] },
			{
				compact: true,
				actions: false,
				extra: [
					trove
						? `<span class="sig up" title="Also in Trove's column">Trove #${trove}</span>`
						: '',
					x.inIndex
						? ''
						: `<span class="sig down" title="Not in the Trove index, so no vectors to compare">not indexed</span>`,
				].join(''),
			},
		);
	});
	return `<div><h4 class="small" style="text-transform:uppercase">On theguardian.com · <span class="muted">${esc(sourceLabels[g.source] ?? g.source)}</span></h4>
		<div class="small muted" style="margin-bottom:6px">${g.heading ? `<b>${esc(g.heading)}</b>: ` : ''}${esc(g.reason)}</div>
		<div class="results">${cards.join('') || '<div class="empty">No onward container under this article.</div>'}</div></div>`;
}

/** The right column: Trove's neighbours for the chosen field, or the RRF fusion of all of them. */
function troveColumn(r, field, guardianRanks) {
	const options = [
		...r.perField.map((p) => [p.field, `via ${p.field}`]),
		[fusedKey, 'Fused (RRF of all fields)'],
	]
		.map(
			([v, label]) =>
				`<option value="${v}" ${v === field ? 'selected' : ''}>${esc(label)}</option>`,
		)
		.join('');
	const cards = troveList(r, field).map((x) => {
		const g = guardianRanks.get(x.id);
		return card(x, {
			compact: true,
			actions: false,
			extra: [
				g
					? `<span class="sig up" title="Also on theguardian.com">Guardian #${g}</span>`
					: '',
				x.fieldRanks
					? `<span class="mono">${Object.entries(x.fieldRanks)
							.map(([f, rank]) => `${shortField(f)}#${rank}`)
							.join(' ')}</span>`
					: '',
			].join(''),
		});
	});
	return `<div><h4 class="small" style="text-transform:uppercase;color:var(--accent);margin-bottom:0">Trove <select class="side">${options}</select></h4>
		<div class="small muted" style="margin-bottom:6px">${field === fusedKey ? 'Reciprocal rank fusion of the k-NN lists for every field' : `k-NN on the article's stored ${esc(field)} vector`}</div>
		<div class="results">${cards.join('')}</div></div>`;
}

function renderColumns(r, g) {
	const fields = r.perField.map((p) => p.field);
	if (side !== fusedKey && !fields.includes(side)) side = fields[0] ?? fusedKey;
	const list = troveList(r, side);
	const troveIds = list.map((x) => x.id);
	const guardianIds = g.results?.map((x) => x.id) ?? [];
	const troveRanks = new Map(troveIds.map((id, i) => [id, i + 1]));
	const guardianRanks = new Map(guardianIds.map((id, i) => [id, i + 1]));
	const shared = guardianIds.filter((id) => troveRanks.has(id)).length;
	const guardianCos = mean(
		(g.results ?? []).flatMap((x) =>
			x.cosines[side] === undefined ? [] : [x.cosines[side]],
		),
	);
	const troveCos = mean(
		list.flatMap((x) => (x.cosine === undefined ? [] : [x.cosine])),
	);
	const cols = $('.cols', el);
	cols.innerHTML = `<div class="small muted" style="grid-column:1/-1">
			${guardianIds.length ? `${shared} of ${guardianIds.length} Guardian picks are in Trove's top ${list.length} · Jaccard ${fmt(jaccard(guardianIds, troveIds), 2)}` : 'No Guardian picks to compare'}
			${side !== fusedKey && guardianCos !== undefined ? ` · mean ${esc(side)} cosine to this article: Guardian ${fmt(guardianCos)}, Trove ${fmt(troveCos)}` : ''}
		</div>
		${guardianColumn(g, side, troveRanks)}
		${troveColumn(r, side, guardianRanks)}`;
	$('select.side', cols).onchange = (e) => {
		side = e.target.value;
		renderColumns(r, g);
	};
	// Clicking a card pivots to it, so the audience can walk the graph
	cols.querySelectorAll('.card.compact').forEach((c) => {
		c.style.cursor = 'pointer';
		c.addEventListener('click', (e) => {
			if (e.target.closest('a')) return;
			run(c.dataset.id);
		});
	});
	hydrateThumbs(cols);
}

async function run(id) {
	current = id;
	$('input.sid', el).value = id;
	const out = $('.out', el);
	await busy($('button.go', el), out, async () => {
		const [r, g] = await Promise.all([
			api('similar', {
				id,
				settings: store.settings,
				filters: activeFilters(),
				excludeSameSection: $('.xsec', el).checked,
			}),
			// The Guardian's picks come from public endpoints, so a failure there shouldn't hide Trove's
			api(`guardian-related?id=${encodeURIComponent(id)}`).catch((e) => ({
				error: e.message,
			})),
		]);
		const src = r.source;
		out.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1fr) 420px;align-items:start">
			<div>${card({ ...src, rank: '★' })}</div>
			<div class="panel"><h4>Field-to-field cosine (this article)</h4>${matrix(src.fieldCosine.fields.map(shortField), src.fieldCosine.matrix, { lo: 0.3, hi: 1 })}
			<div class="small muted mono" style="margin-top:6px">‖v‖: ${Object.entries(
				src.norms,
			)
				.map(([f, n]) => `${shortField(f)} ${fmt(n, 4)}`)
				.join(' · ')}</div></div>
		</div>
		<div class="grid mt cols" style="grid-template-columns:repeat(2, minmax(0,1fr));align-items:start"></div>
		<div class="panel mt"><h4>Do the fields agree?</h4><table><tr><th>Field A</th><th>Field B</th><th class="num">Jaccard@${store.settings.size}</th><th class="num">RBO</th></tr>
		${r.agreement.map((a) => `<tr><td>${a.a}</td><td>${a.b}</td><td class="num">${fmt(a.jaccard, 2)}</td><td class="num">${fmt(a.rbo, 2)}</td></tr>`).join('')}</table>
		<p class="small muted">Trove's lists are k-NN queries using one of the article's <i>stored</i> vectors, so no Bedrock call is needed. The Guardian's picks replay dotcom-rendering's onward logic (story package, then series, then popular in tag, then CAPI related) for a UK reader who isn't ad-free. Total ${ms(Math.max(r.timings.total, g.timings?.total ?? 0))}.</p></div>`;
		renderColumns(r, g);
		hydrateThumbs(out);
		inspect([...r.traces, ...(g.traces ?? [])], { total: r.timings.total });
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
		<span class="muted">Click any neighbour to hop to it.</span></div>
		<div class="filter-slot"></div></div>
		<div class="out"><div class="empty">Pick an article: what theguardian.com shows under it, next to Trove&#39;s neighbours by headline, standfirst, both, body preview or an RRF fusion of all four.</div></div>`;
	$('button.go', el).onclick = () => run(toId($('input.sid', el).value));
	$('input.sid', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && run(toId(e.target.value)),
	);
	$('button.rnd', el).onclick = random;
	filterPanel($('.filter-slot', el), {
		id: 'similar',
		note: 'Filters Trove’s neighbours, not the Guardian’s picks.',
	});
	onFiltersChange(() => state.current === 'similar' && current && run(current));
	$('.xsec', el).onchange = () => current && run(current);
}

function show(params) {
	if (params.id) run(params.id);
}

export default {
	id: 'similar',
	title: 'Like this',
	hint: "The Guardian's related content vs Trove's neighbours",
	mount,
	show,
};
