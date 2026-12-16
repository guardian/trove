import {
	$,
	$$,
	activeFilters,
	ago,
	api,
	esc,
	errorBox,
	fetchCapi,
	fieldOptions,
	fmt,
	hydrateThumbs,
	int,
	ms,
	palette,
	pillarHex,
	spinner,
	state,
	thumbnailOf,
	tooltip,
} from '../core.js';
import { filterPanel } from '../filters.js';

/**
 * A fixed, zoomable map of the latest N articles: one UMAP layout built and cached on the server. Queries and
 * their results are projected onto it, so the layout doesn't move and you can see where things land.
 */

let el;
let atlas;
let located;
let colourBy = 'region';
let view = { scale: 1, x: 0, y: 0 };
let hover;
let selected;
let highlight;
let mouse = { x: 0, y: 0 };
let raf;
let sx = new Float32Array(0);
let sy = new Float32Array(0);
let resultScreen = [];
const requested = new Set();
const sectionColours = new Map();

const PAD = 24;

const mapParams = () => ({
	n: Number($('.mn', el).value),
	field: $('.mfield', el).value,
	nNeighbors: Number($('.mnn', el).value),
	minDist: Number($('.mmd', el).value),
	filters: activeFilters(),
});

const geometry = () => {
	const c = $('canvas.map', el);
	const r = c.getBoundingClientRect();
	const base = Math.min(r.width, r.height) - 2 * PAD;
	return { c, w: r.width, h: r.height, base };
};
const toScreen = (x, y, g) => [
	g.w / 2 + (x - 0.5) * g.base * view.scale + view.x,
	g.h / 2 + (y - 0.5) * g.base * view.scale + view.y,
];

const ageRank = new Map();
const colourOf = (p, i) => {
	if (colourBy === 'pillar') return pillarHex(p.pillarId);
	if (colourBy === 'section') {
		if (!sectionColours.has(p.sectionId))
			sectionColours.set(
				p.sectionId,
				palette[sectionColours.size % palette.length],
			);
		return sectionColours.get(p.sectionId);
	}
	if (colourBy === 'age') {
		const t = ageRank.get(p.id) ?? 0;
		return `hsl(${50 + t * 170}, 85%, ${60 - t * 15}%)`;
	}
	if (colourBy === 'similarity' && located) {
		const t = Math.max(0, Math.min(1, (located.cosines[i] - 0.05) / 0.45));
		return `hsl(${220 - t * 170}, 90%, ${30 + t * 35}%)`;
	}
	return palette[p.region % palette.length];
};

const requestDraw = () => {
	cancelAnimationFrame(raf);
	raf = requestAnimationFrame(draw);
};

function draw() {
	if (!atlas) return;
	const g = geometry();
	const dpr = window.devicePixelRatio || 1;
	if (g.c.width !== Math.round(g.w * dpr)) {
		g.c.width = Math.round(g.w * dpr);
		g.c.height = Math.round(g.h * dpr);
	}
	const ctx = g.c.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.clearRect(0, 0, g.w, g.h);

	const pts = atlas.points;
	const r0 = Math.max(1.3, Math.min(4, 3 * (1000 / pts.length) ** 0.25));
	const r = r0 * view.scale ** 0.3;
	const dim = located && colourBy !== 'similarity';
	const resultIds = new Set(located?.results.map((x) => x.id));
	ctx.globalAlpha = dim ? 0.22 : 0.85;
	for (let i = 0; i < pts.length; i++) {
		const p = pts[i];
		const [x, y] = toScreen(p.x, p.y, g);
		sx[i] = x;
		sy[i] = y;
		if (x < -r || y < -r || x > g.w + r || y > g.h + r) continue;
		if (resultIds.has(p.id)) continue;
		ctx.fillStyle = colourOf(p, i);
		ctx.beginPath();
		ctx.arc(x, y, r, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.globalAlpha = 1;

	labels(ctx, g);

	if (located) {
		const [qx, qy] = toScreen(located.query.x, located.query.y, g);
		resultScreen = located.results.map((res) => {
			const [x, y] = toScreen(res.x, res.y, g);
			return { res, x, y };
		});
		ctx.strokeStyle = 'rgba(5,41,98,0.3)';
		ctx.lineWidth = 1;
		resultScreen.slice(0, 10).forEach((s) => {
			ctx.beginPath();
			ctx.moveTo(qx, qy);
			ctx.lineTo(s.x, s.y);
			ctx.stroke();
		});
		const rr = Math.max(3.5, r * 1.8);
		[...resultScreen].reverse().forEach(({ res, x, y }) => {
			const on = highlight === res.id;
			ctx.fillStyle = res.inMap ? '#ffe500' : '#ff7f0f';
			ctx.strokeStyle = '#06080c';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.arc(x, y, on ? rr * 1.8 : rr, 0, Math.PI * 2);
			ctx.fill();
			ctx.stroke();
			if (on || res.rank <= 10) {
				ctx.font = '700 10px Inter, sans-serif';
				ctx.textAlign = 'left';
				ctx.lineWidth = 3;
				ctx.strokeStyle = '#fff';
				ctx.strokeText(String(res.rank), x + rr + 2, y - rr);
				ctx.fillStyle = '#121212';
				ctx.fillText(String(res.rank), x + rr + 2, y - rr);
			}
		});
		star(ctx, qx, qy, 12);
	} else resultScreen = [];

	for (const p of [hover, selected]) {
		if (!p) continue;
		const i = atlas.index.get(p.id);
		if (i === undefined) continue;
		ctx.strokeStyle = '#121212';
		ctx.lineWidth = 2;
		ctx.beginPath();
		ctx.arc(sx[i], sy[i], Math.max(5, r * 2.2), 0, Math.PI * 2);
		ctx.stroke();
	}
}

/** Region names, big ones first, skipping any that would overlap one already drawn. Finer ones appear on zoom. */
function labels(ctx, g) {
	if (!$('.mlabels', el).checked) return;
	const boxes = [];
	const tiers = [
		{ regions: atlas.regions, font: 700, size: 14, show: view.scale < 4 },
		{ regions: atlas.subregions, font: 600, size: 11, show: view.scale >= 1.8 },
	];
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	for (const tier of tiers) {
		if (!tier.show) continue;
		ctx.font = `${tier.font} ${tier.size}px Inter, sans-serif`;
		for (const rg of [...tier.regions].sort((a, b) => b.size - a.size)) {
			if (!rg.label) continue;
			const [x, y] = toScreen(rg.x, rg.y, g);
			if (x < 0 || y < 0 || x > g.w || y > g.h) continue;
			const w = ctx.measureText(rg.label).width + 8;
			const box = [x - w / 2, y - tier.size, x + w / 2, y + tier.size];
			if (
				boxes.some(
					(b) =>
						b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3],
				)
			)
				continue;
			boxes.push(box);
			ctx.lineWidth = 4;
			ctx.strokeStyle = 'rgba(255,255,255,0.9)';
			ctx.strokeText(rg.label, x, y);
			ctx.fillStyle =
				colourBy === 'region' && tier.regions === atlas.regions
					? palette[rg.id % palette.length]
					: '#121212';
			ctx.fillText(rg.label, x, y);
		}
	}
	ctx.textBaseline = 'alphabetic';
}

function star(ctx, x, y, r) {
	ctx.save();
	ctx.shadowColor = '#ffe500';
	ctx.shadowBlur = 18;
	ctx.fillStyle = '#ffe500';
	ctx.strokeStyle = '#06080c';
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	for (let i = 0; i < 10; i++) {
		const a = (Math.PI / 5) * i - Math.PI / 2;
		const rr = i % 2 ? r / 2.4 : r;
		ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
	}
	ctx.closePath();
	ctx.fill();
	ctx.stroke();
	ctx.restore();
}

/** The nearest article to the cursor, preferring query results as they're drawn on top. */
function nearest(mx, my) {
	let best;
	let bd = 100;
	for (const s of resultScreen) {
		const d = (s.x - mx) ** 2 + (s.y - my) ** 2;
		if (d < bd) {
			bd = d;
			best = s.res;
		}
	}
	if (best) return best;
	for (let i = 0; i < sx.length; i++) {
		const d = (sx[i] - mx) ** 2 + (sy[i] - my) ** 2;
		if (d < bd) {
			bd = d;
			best = atlas.points[i];
		}
	}
	return best;
}

const cosineOf = (p) => {
	const i = atlas.index.get(p.id);
	return located
		? (located.results.find((x) => x.id === p.id)?.cosine ??
				(i !== undefined ? located.cosines[i] : undefined))
		: undefined;
};

function showTooltip(p) {
	const thumb = thumbnailOf(p.id);
	const cos = cosineOf(p);
	const res = located?.results.find((x) => x.id === p.id);
	tooltip.show(
		`${thumb ? `<img src="${esc(thumb)}" style="width:100%;border-radius:4px;margin-bottom:4px"/>` : ''}<b>${esc(p.headline)}</b>
		<div class="muted small">${esc(p.sectionId ?? '')} · ${ago(p.webPublicationDate)}${res ? ` · result #${res.rank}${res.inMap ? '' : ' (not in sample, placed by UMAP transform)'}` : ''}${cos !== undefined ? ` · cos ${fmt(cos)}` : ''}</div>`,
		mouse.cx,
		mouse.cy,
	);
}

/** Thumbnails are fetched lazily from CAPI, for the hovered article and its on-screen neighbours. */
let thumbTimer;
function loadThumbs(p) {
	clearTimeout(thumbTimer);
	if (requested.has(p.id)) return;
	thumbTimer = setTimeout(async () => {
		const i = atlas.index.get(p.id);
		const ids = [p.id];
		if (i !== undefined) {
			const near = [];
			for (let j = 0; j < sx.length; j++) {
				const d = (sx[j] - sx[i]) ** 2 + (sy[j] - sy[i]) ** 2;
				if (d < 3600 && !requested.has(atlas.points[j].id))
					near.push([d, atlas.points[j].id]);
			}
			near.sort((a, b) => a[0] - b[0]);
			ids.push(...near.slice(0, 49).map((x) => x[1]));
		}
		ids.forEach((id) => requested.add(id));
		await fetchCapi(ids);
		if (hover?.id === p.id) showTooltip(p);
	}, 120);
}

function legend() {
	const L = $('.legend', el);
	if (colourBy === 'region') {
		L.innerHTML = [...atlas.regions]
			.sort((a, b) => b.size - a.size)
			.map(
				(rg) =>
					`<div class="item" data-r="${rg.id}" title="Zoom to this region"><span class="dot" style="background:${palette[rg.id % palette.length]}"></span><span>${esc(rg.label || '(unlabelled)')}</span><span class="spacer"></span><span class="muted mono">${rg.size}</span></div>`,
			)
			.join('');
		$$('.item', L).forEach(
			(it) =>
				(it.onclick = () => {
					const rg = atlas.regions[Number(it.dataset.r)];
					const members = atlas.points.filter((p) => p.region === rg.id);
					flyToFit(members);
				}),
		);
	} else if (colourBy === 'similarity') {
		L.innerHTML =
			'<div class="small muted">Colour = cosine of every article to the query (blue → yellow)</div>';
	} else if (colourBy === 'age') {
		L.innerHTML = `<div class="small muted">Newest (yellow) → oldest (blue): ${ago(atlas.newest)} → ${ago(atlas.oldest)}</div>`;
	} else {
		const key = colourBy === 'pillar' ? 'pillarId' : 'sectionId';
		const counts = new Map();
		atlas.points.forEach((p, i) => {
			const c = counts.get(p[key]) ?? { n: 0, i };
			c.n++;
			counts.set(p[key], c);
		});
		L.innerHTML = [...counts.entries()]
			.sort((a, b) => b[1].n - a[1].n)
			.slice(0, 30)
			.map(
				([k, c]) =>
					`<div class="item"><span class="dot" style="background:${colourOf(atlas.points[c.i], c.i)}"></span><span>${esc(k ?? '(none)')}</span><span class="spacer"></span><span class="muted mono">${c.n}</span></div>`,
			)
			.join('');
	}
}

function details(p) {
	const box = $('.sel', el);
	box.style.display = p ? '' : 'none';
	if (!p) return;
	const cos = cosineOf(p);
	box.innerHTML = `<div class="thumb" data-thumb="${esc(p.id)}" style="height:120px"></div>
		<a class="headline" href="https://www.theguardian.com/${esc(p.id)}" target="_blank" rel="noreferrer">${esc(p.headline)}</a>
		<div class="meta"><span>${esc(p.sectionId ?? '')}</span><span>${ago(p.webPublicationDate)}</span>${cos !== undefined ? `<span class="mono">cos ${fmt(cos)}</span>` : ''}</div>
		<div class="row mt" data-id="${esc(p.id)}"><button class="small" data-act="like">≈ Like this</button><button class="small" data-act="vectors">⌗ Vectors</button></div>`;
	hydrateThumbs(box);
}

function resultsPanel() {
	const box = $('.results', el);
	if (!located) {
		box.innerHTML = '';
		return;
	}
	const t = located.timings;
	const q = located.query;
	const outside = located.results.filter((x) => !x.inMap).length;
	box.innerHTML = `<div class="small muted">Lands in <b>${esc(atlas.regions[q.region]?.label ?? '?')}</b> › ${esc(atlas.subregions[q.subregion]?.label ?? '?')}<br>
		${located.results.length} results, ${outside} outside the sample (orange) · embed ${ms(t.embed)} · k-NN ${ms(t.search)} · project ${ms(t.project)}</div>
		<div class="row mt"><button class="small fit">Zoom to results</button><button class="small clear">Clear</button></div>
		<div class="mlist mt">${located.results
			.map(
				(res) =>
					`<div class="mres" data-rid="${esc(res.id)}"><span class="mono muted">${res.rank}</span><span class="dot" style="background:${res.inMap ? '#ffe500' : '#ff7f0f'}"></span><span class="hl">${esc(res.headline)}</span><span class="mono muted">${fmt(res.cosine, 2)}</span></div>`,
			)
			.join('')}</div>`;
	$('.fit', box).onclick = () => flyToFit(located.results, located.query);
	$('.clear', box).onclick = () => {
		located = undefined;
		if (colourBy === 'similarity') colourBy = 'region';
		syncColour();
		resultsPanel();
		requestDraw();
	};
	$$('.mres', box).forEach((row) => {
		const res = located.results.find((x) => x.id === row.dataset.rid);
		row.onmouseenter = () => {
			highlight = res.id;
			requestDraw();
		};
		row.onmouseleave = () => {
			highlight = undefined;
			requestDraw();
		};
		row.onclick = () => {
			selected = res;
			details(res);
			flyTo(res.x, res.y, Math.max(view.scale, 6));
		};
	});
}

/** Animates the view so that unit-square point (x, y) is centred at the given scale. */
function flyTo(x, y, scale) {
	const g = geometry();
	const from = { ...view };
	const to = {
		scale,
		x: -(x - 0.5) * g.base * scale,
		y: -(y - 0.5) * g.base * scale,
	};
	const t0 = performance.now();
	const step = (t) => {
		const k = Math.min(1, (t - t0) / 500);
		const e = 1 - (1 - k) ** 3;
		// Interpolate scale geometrically, so zooming feels even
		view.scale = from.scale * (to.scale / from.scale) ** e;
		view.x = from.x + (to.x - from.x) * e;
		view.y = from.y + (to.y - from.y) * e;
		draw();
		if (k < 1) requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
}

function flyToFit(items, extra) {
	const all = extra ? [...items, extra] : items;
	if (!all.length) return;
	const xs = all.map((p) => p.x);
	const ys = all.map((p) => p.y);
	const [x0, x1, y0, y1] = [
		Math.min(...xs),
		Math.max(...xs),
		Math.min(...ys),
		Math.max(...ys),
	];
	const span = Math.max(x1 - x0, y1 - y0, 0.02) * 1.25;
	flyTo((x0 + x1) / 2, (y0 + y1) / 2, Math.min(40, Math.max(1, 1 / span)));
}

function syncColour() {
	$('.mcolour option[value="similarity"]', el).disabled = !located;
	$('.mcolour', el).value = colourBy;
	if (atlas) legend();
}

async function build(rebuild = false) {
	const out = $('.stats', el);
	const btn = $('button.build', el);
	const params = mapParams();
	btn.disabled = true;
	out.innerHTML = spinner('Building the map…');
	const poll = setInterval(async () => {
		const p = await api('atlas/progress', params).catch(() => ({}));
		if (p.stage)
			out.innerHTML = spinner(
				`Building the map: ${p.stage}${p.total > 1 ? ` ${int(p.done)} / ${int(p.total)}` : ''}…`,
			);
	}, 400);
	try {
		const a = await api('atlas', { ...params, rebuild });
		a.index = new Map(a.points.map((p, i) => [p.id, i]));
		const dated = a.points
			.filter((p) => p.webPublicationDate)
			.sort((x, y) => y.webPublicationDate.localeCompare(x.webPublicationDate));
		ageRank.clear();
		dated.forEach((p, i) =>
			ageRank.set(p.id, i / Math.max(1, dated.length - 1)),
		);
		a.newest = dated[0]?.webPublicationDate;
		a.oldest = dated.at(-1)?.webPublicationDate;
		const changed = atlas?.key !== a.key;
		atlas = a;
		sx = new Float32Array(a.points.length);
		sy = new Float32Array(a.points.length);
		if (changed) {
			located = undefined;
			selected = undefined;
			view = { scale: 1, x: 0, y: 0 };
			details();
		}
		const t = a.timings;
		out.innerHTML = `<div class="mono small">${int(a.points.length)} latest articles with a ${esc(a.field)} vector${Object.keys(params.filters).length ? ' (filtered)' : ''} · UMAP (cosine) · ${a.regions.length} regions / ${a.subregions.length} subregions (2D k-means, named by tf-idf of keyword tags)<br>
			built ${ago(a.builtAt)}${a.cached ? ' (cached)' : ` in ${ms(t.total)}: fetch ${ms(t.fetch)} · UMAP ${ms(t.project)} · regions ${ms(t.regions)}`}</div>`;
		syncColour();
		resultsPanel();
		requestDraw();
	} catch (e) {
		out.innerHTML = errorBox(e);
	} finally {
		clearInterval(poll);
		btn.disabled = false;
	}
}

async function locate() {
	const text = $('.mq', el).value.trim();
	if (!text) return;
	if (!atlas) await build();
	if (!atlas) return;
	const btn = $('button.locate', el);
	const box = $('.results', el);
	btn.disabled = true;
	box.innerHTML = spinner('Embedding and projecting…');
	try {
		located = await api('atlas/locate', {
			...mapParams(),
			text,
			k: Number($('.mk', el).value),
		});
		state.lastQuery = text;
		syncColour();
		resultsPanel();
		flyToFit(located.results.slice(0, 15), located.query);
	} catch (e) {
		box.innerHTML = errorBox(e);
	} finally {
		btn.disabled = false;
	}
}

function mount(root) {
	el = root;
	el.innerHTML = `<div class="row" style="margin-bottom:12px">
		<label class="small muted">latest <input type="number" class="mn" value="10000" min="50" max="20000" step="1000" style="width:80px"/> articles</label>
		<select class="mfield">${fieldOptions('headlineAndStandfirst')}</select>
		<label class="small muted">nNeighbors <input type="number" class="mnn" value="15" min="2" max="100" style="width:55px"/></label>
		<label class="small muted">minDist <input type="number" class="mmd" value="0.1" step="0.05" min="0" max="1" style="width:60px"/></label>
		<button class="build">Build map</button>
		<button class="rebuild small" title="Fetch and lay out again, e.g. after new articles are indexed">↻ Rebuild</button>
	</div>
	<div class="filter-slot"></div>
	<div class="map-wrap"><div><canvas class="map"></canvas><div class="stats small mt"></div></div>
	<div class="stack">
		<div class="panel"><div class="row"><input class="mq" placeholder="Find on the map, e.g. climate protest" style="flex:1"/>
			<label class="small muted">k <input type="number" class="mk" value="50" min="1" max="200" style="width:55px"/></label>
			<button class="primary locate">Locate</button></div>
			<div class="results mt"></div></div>
		<div class="panel sel" style="display:none"></div>
		<div class="panel"><div class="row"><label class="small muted">colour by</label>
			<select class="mcolour"><option value="region">region</option><option value="pillar">pillar</option><option value="section">section</option><option value="age">age</option><option value="similarity" disabled>similarity to query</option></select>
			<label class="check small"><input type="checkbox" class="mlabels" checked/> labels</label></div>
			<div class="legend mt" style="max-height:30vh;overflow:auto"></div></div>
		<div class="small muted">Scroll to zoom, drag to pan, double-click to reset. Hover for the thumbnail, click for details, ⌘/Ctrl-click to open the article. The layout is fitted once over the sample and cached on the server; queries are projected onto it with UMAP's transform, so the map doesn't move.</div>
	</div></div>`;
	filterPanel($('.filter-slot', el), {
		id: 'map',
		note: 'The map is laid out over the filtered articles: build it again to apply changes. Located queries use the filters the map was built with.',
	});
	const c = $('canvas.map', el);
	$('button.build', el).onclick = () => build();
	$('button.rebuild', el).onclick = () => build(true);
	$('button.locate', el).onclick = locate;
	$('.mq', el).addEventListener(
		'keydown',
		(e) => e.key === 'Enter' && locate(),
	);
	$('.mcolour', el).onchange = (e) => {
		colourBy = e.target.value;
		syncColour();
		requestDraw();
	};
	$('.mlabels', el).onchange = requestDraw;
	c.addEventListener(
		'wheel',
		(e) => {
			e.preventDefault();
			const r = c.getBoundingClientRect();
			const mx = e.clientX - r.left - r.width / 2;
			const my = e.clientY - r.top - r.height / 2;
			const f = Math.min(
				200 / view.scale,
				Math.max(0.5 / view.scale, Math.exp(-e.deltaY * 0.0015)),
			);
			view.x = mx - (mx - view.x) * f;
			view.y = my - (my - view.y) * f;
			view.scale *= f;
			tooltip.hide();
			requestDraw();
		},
		{ passive: false },
	);
	let drag;
	c.addEventListener('mousedown', (e) => {
		drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
	});
	window.addEventListener('mouseup', (e) => {
		if (drag && !drag.moved && e.target === c && atlas) {
			const r = c.getBoundingClientRect();
			const p = nearest(e.clientX - r.left, e.clientY - r.top);
			if (p && (e.metaKey || e.ctrlKey)) {
				window.open(
					`https://www.theguardian.com/${p.id}`,
					'_blank',
					'noreferrer',
				);
			} else {
				selected = p;
				details(p);
				requestDraw();
			}
		}
		drag = undefined;
	});
	c.addEventListener('mousemove', (e) => {
		if (!atlas) return;
		const r = c.getBoundingClientRect();
		mouse = { cx: e.clientX, cy: e.clientY };
		if (drag) {
			if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3)
				drag.moved = true;
			view.x = drag.vx + e.clientX - drag.x;
			view.y = drag.vy + e.clientY - drag.y;
			tooltip.hide();
			requestDraw();
			return;
		}
		const p = nearest(e.clientX - r.left, e.clientY - r.top);
		if (p?.id !== hover?.id) {
			hover = p;
			requestDraw();
		}
		if (p) {
			showTooltip(p);
			loadThumbs(p);
		} else tooltip.hide();
	});
	c.addEventListener('mouseleave', () => {
		tooltip.hide();
		hover = undefined;
		requestDraw();
	});
	c.addEventListener('dblclick', () => flyTo(0.5, 0.5, 1));
	window.addEventListener('resize', requestDraw);
}

function show(params) {
	if (params.text) {
		$('.mq', el).value = params.text;
		locate();
	} else if (!atlas) {
		$('.mq', el).value = state.lastQuery || '';
		build();
	} else requestDraw();
}

export default {
	id: 'map',
	title: 'Map',
	hint: 'A fixed UMAP map of the latest articles, with queries projected onto it',
	mount,
	show,
};
