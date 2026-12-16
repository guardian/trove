import { bindCombobox, comboboxHtml } from '../combobox.js';
import {
	$,
	$$,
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
	toId,
} from '../core.js';
import { filterPanel, onFiltersChange } from '../filters.js';

let el;
let current;
let showLinks = false;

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

/** Trove's neighbours for a field, cut to as many as the Guardian shows so the columns compare like for like. */
const troveList = (r, field, g) => {
	const list = r.perField.find((p) => p.field === field)?.results ?? [];
	return g.results?.length ? list.slice(0, g.results.length) : list;
};

/** The left column: what theguardian.com shows under the article. */
function guardianColumn(g, field, troveRanks) {
	if (g.error)
		return `<div data-col="guardian"><h4 class="small" style="text-transform:uppercase">On theguardian.com</h4>${errorBox(new Error(g.error))}</div>`;
	const cards = g.results.map((x) => {
		const trove = troveRanks.get(x.id);
		return card(
			{ ...x, cosine: x.cosines[field] },
			{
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
	return `<div data-col="guardian"><h4 class="small" style="text-transform:uppercase">On theguardian.com · <span class="muted">${esc(sourceLabels[g.source] ?? g.source)}</span></h4>
		<div class="small muted" style="margin-bottom:6px">${g.heading ? `<b>${esc(g.heading)}</b>: ` : ''}${esc(g.reason)}</div>
		<div class="results">${cards.join('') || '<div class="empty">No onward container under this article.</div>'}</div></div>`;
}

/** The right column: Trove's neighbours for the chosen field. */
function troveColumn(r, field, list, guardianRanks) {
	const options = r.perField
		.map((p) => [p.field, `via ${p.field}`])
		.map(
			([v, label]) =>
				`<option value="${v}" ${v === field ? 'selected' : ''}>${esc(label)}</option>`,
		)
		.join('');
	const cards = list.map((x) => {
		const g = guardianRanks.get(x.id);
		return card(x, {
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
	return `<div data-col="trove"><h4 class="small" style="text-transform:uppercase;color:var(--accent-ink);margin-bottom:0">Trove <select class="side">${options}</select></h4>
		<div class="small muted" style="margin-bottom:6px">k-NN on the article's stored ${esc(field)} vector</div>
		<div class="results">${cards.join('')}</div></div>`;
}

function renderColumns(r, g) {
	const fields = r.perField.map((p) => p.field);
	if (!fields.includes(side)) side = fields[0];
	const list = troveList(r, side, g);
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
			${guardianCos !== undefined ? ` · mean ${esc(side)} cosine to this article: Guardian ${fmt(guardianCos)}, Trove ${fmt(troveCos)}` : ''}
		</div>
		${guardianColumn(g, side, troveRanks)}
		${troveColumn(r, side, list, guardianRanks)}`;
	$('select.side', cols).onchange = (e) => {
		side = e.target.value;
		renderColumns(r, g);
	};
	// Clicking a card pivots to it, so the audience can walk the graph
	cols.querySelectorAll('.card').forEach((c) => {
		c.style.cursor = 'pointer';
		c.addEventListener('click', (e) => {
			if (e.target.closest('a')) return;
			run(c.dataset.id);
		});
	});
	hydrateThumbs(cols);
	links();
}

/** Like Compare: curves between the same article in both columns, and hover highlights it in both. */
function links() {
	const cols = $('.cols', el);
	if (!cols) return;
	cols.classList.toggle('linked', showLinks);
	$('svg.links', cols)?.remove();
	const cards = $$('.card', cols);
	cards.forEach((c) => {
		c.onmouseenter = showLinks
			? () =>
					$$(`.card[data-id="${CSS.escape(c.dataset.id)}"]`, cols).forEach(
						(x) => x.classList.add('hl'),
					)
			: null;
		c.onmouseleave = showLinks
			? () => $$('.card.hl', cols).forEach((x) => x.classList.remove('hl'))
			: null;
	});
	if (!showLinks) return;
	const box = cols.getBoundingClientRect();
	const pos = (col) =>
		new Map(
			$$(`[data-col="${col}"] .card`, cols).map((c) => {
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
	const trove = pos('trove');
	const paths = [...pos('guardian').entries()]
		.filter(([id]) => trove.has(id))
		.map(([id, p]) => {
			const q = trove.get(id);
			const mx = (p.r + q.l) / 2;
			return `<path d="M${p.r},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.l},${q.y}" stroke="#0077b6" stroke-width="1.5" fill="none" opacity="0.65"><title>${esc(id)}</title></path>`;
		})
		.join('');
	cols.insertAdjacentHTML('beforeend', `<svg class="links">${paths}</svg>`);
}

async function run(id) {
	current = id;
	$('input.sid', el).value = id;
	const out = $('.out', el);
	const similar = (size) =>
		api('similar', {
			id,
			settings: { ...store.settings, size },
			filters: activeFilters(),
			excludeSameSection: $('.xsec', el).checked,
		});
	await busy($('button.go', el), out, async () => {
		const [first, g] = await Promise.all([
			similar(store.settings.size),
			// The Guardian's picks come from public endpoints, so a failure there shouldn't hide Trove's
			api(`guardian-related?id=${encodeURIComponent(id)}`).catch((e) => ({
				error: e.message,
			})),
		]);
		// Story packages are uncapped, so the Guardian can show more than Trove fetched
		const r =
			(g.results?.length ?? 0) > store.settings.size
				? await similar(g.results.length)
				: first;
		const src = r.source;
		out.innerHTML = `<div>${card({ ...src, rank: '★' })}</div>
		<div class="grid mt cols" style="grid-template-columns:repeat(2, minmax(0,1fr));align-items:start"></div>
		<p class="small muted">Trove's lists are k-NN queries using one of the article's <i>stored</i> vectors, so no Bedrock call is needed. The Guardian's picks replay dotcom-rendering's onward logic (story package, then series, then popular in tag, then CAPI related) for a UK reader who isn't ad-free. Total ${ms(Math.max(r.timings.total, g.timings?.total ?? 0))}.</p>`;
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

const when = (d) =>
	d
		? new Date(d).toLocaleString('en-GB', {
				day: 'numeric',
				month: 'short',
				hour: '2-digit',
				minute: '2-digit',
			})
		: '';

/** Demo examples, pinned above the newest articles. */
const pinned = [
	{
		value:
			'lifeandstyle/2026/nov/04/why-tradwives-are-fleeing-the-movement-i-cant-undo-my-past-but-i-can-warn-other-women',
		label:
			'Why tradwives are fleeing the movement: ‘I can’t undo my past – but I can warn other women’',
		note: 'Good',
	},
	{
		value: 'us-news/2026/oct/22/trump-atlantic-ocean-rename-google',
		label: 'Trump says he asked Google CEO to rename Atlantic Ocean on Maps',
		note: 'Good',
	},
	{
		value:
			'film/2026/oct/21/elizabeth-holmes-you-can-see-everything-disgrace-documentary',
		label:
			'‘I’m always being real’: what on earth persuades disgraced people like Elizabeth Holmes to let the cameras in?',
		note: 'Good, due to overtagging/mistagging',
	},
	{
		value: 'world/2025/apr/21/pope-francis-obituary',
		label: 'Pope Francis obituary',
		note: 'Compare with Lord Archer obituary',
	},
	{
		value: 'uk-news/2026/oct/06/lord-archer-of-weston-super-mare-obituary',
		label: 'Lord Archer of Weston-super-Mare obituary',
		note: 'Compare with Pope Francis obituary',
	},
	{
		value: 'world/2026/dec/15/burnham-russia-g20-strategic-defeat',
		label:
			'Burnham insists he took a firm line on Russia at G20 despite ‘strategic defeat’ row',
		note: 'Bad',
	},
	{
		value:
			'football/2026/dec/13/crystal-palace-manchester-united-premier-league-match-report',
		label:
			'Mateta double deepens Pochettino’s relegation fears as Crystal Palace beat Manchester United',
		note: 'Bad',
	},
].map(({ note, ...x }) => ({ ...x, detail: `📌 Example · ${note}` }));

/** The pinned examples, then the newest articles, narrowed by headline as you type. A pasted id or URL shows the newest. */
const recent = async (q) => {
	const query = q.includes('/') ? '' : q;
	const examples = pinned.filter((x) =>
		x.label.toLowerCase().includes(query.toLowerCase()),
	);
	const newest = (await api(`recent?q=${encodeURIComponent(query)}`)).map(
		(d) => ({
			value: d.id,
			label: d.headline,
			detail: [when(d.webPublicationDate), d.sectionId]
				.filter(Boolean)
				.join(' · '),
		}),
	);
	const ids = new Set(examples.map((x) => x.value));
	return [...examples, ...newest.filter((x) => !ids.has(x.value))];
};

function mount(root) {
	el = root;
	el.innerHTML = `<div class="hero"><div class="searchbar">
		${comboboxHtml({
			single: true,
			inputClass: 'q sid',
			label: 'Article',
			placeholder:
				'Type a headline, or paste an article id or theguardian.com URL',
		})}
		<button class="go primary">More like this</button><button class="rnd">🎲 Random</button></div>
		<div class="row small"><label class="check"><input type="checkbox" class="xsec"/> Exclude the article's own section (find cross-section connections)</label>
		<label class="check"><input type="checkbox" class="links-toggle"/> Show links between shared articles</label>
		<span class="muted">Click any neighbour to hop to it.</span></div>
		<div class="filter-slot"></div></div>
		<div class="out"><div class="empty">Pick an article: what theguardian.com shows under it, next to Trove&#39;s neighbours by headline, standfirst, both or body preview.</div></div>`;
	$('button.go', el).onclick = () => run(toId($('input.sid', el).value));
	bindCombobox($('.searchbar .combo', el), {
		single: true,
		commitOnChange: false,
		suggest: recent,
		onCommit: (text) => text.trim() && run(toId(text)),
	});
	$('button.rnd', el).onclick = random;
	filterPanel($('.filter-slot', el), {
		id: 'similar',
		note: 'Filters Trove’s neighbours, not the Guardian’s picks.',
	});
	onFiltersChange(() => state.current === 'similar' && current && run(current));
	$('.xsec', el).onchange = () => current && run(current);
	$('.links-toggle', el).onchange = (e) => {
		showLinks = e.target.checked;
		links();
	};
	window.addEventListener('resize', () => showLinks && links());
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
