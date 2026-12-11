// Tiny SVG/canvas charts, so the demo has no front-end dependencies.
import { esc, fmt } from './core.js';

/** Horizontal labelled bars. */
export function bars(
	items,
	{
		width: W = 600,
		colour = '#4fc3f7',
		max,
		format = (v) => v.toLocaleString(),
		labelWidth = 170,
	} = {},
) {
	const m = max ?? Math.max(1, ...items.map((i) => i.value));
	const rowH = 18;
	const h = items.length * rowH;
	return `<svg class="chart" viewBox="0 0 ${W} ${h}">${items
		.map((it, i) => {
			const w = ((W - labelWidth - 70) * it.value) / m;
			return `<g transform="translate(0 ${i * rowH})">
			<text x="${labelWidth - 6}" y="12" text-anchor="end">${esc(String(it.label).slice(0, 32))}</text>
			<rect x="${labelWidth}" y="3" width="${Math.max(1, w)}" height="${rowH - 6}" rx="2" fill="${it.colour ?? colour}"><title>${esc(it.label)}: ${format(it.value)}</title></rect>
			<text x="${labelWidth + w + 6}" y="12">${format(it.value)}</text></g>`;
		})
		.join('')}</svg>`;
}

/** Vertical columns, e.g. a time series. */
export function columns(
	items,
	{ width: W = 600, height = 140, colour = '#ffe500', labelEvery } = {},
) {
	const m = Math.max(1, ...items.map((i) => i.value));
	const n = items.length || 1;
	const bw = W / n;
	const every = labelEvery ?? Math.ceil(n / 8);
	return `<svg class="chart" viewBox="0 0 ${W} ${height + 18}">
	<line class="axis" x1="0" x2="${W}" y1="${height}" y2="${height}"/>
	${items
		.map((it, i) => {
			const h = (height * it.value) / m;
			return `<rect x="${i * bw + 0.5}" y="${height - h}" width="${Math.max(1, bw - 1)}" height="${h}" fill="${it.colour ?? colour}" opacity="0.85"><title>${esc(it.label)}: ${it.value.toLocaleString()}</title></rect>
			${i % every === 0 ? `<text x="${i * bw}" y="${height + 13}">${esc(it.label)}</text>` : ''}`;
		})
		.join('')}
	<text x="${W}" y="10" text-anchor="end">max ${m.toLocaleString()}</text></svg>`;
}

/** Histogram from {min, max, width, counts}, with an optional overlay and vertical markers. */
export function hist(
	h,
	{
		width: W = 600,
		colour = '#4fc3f7',
		overlay,
		overlayColour = '#ffe500',
		height = 140,
		markers = [],
		digits = 2,
		labels,
	} = {},
) {
	if (!h) return '';
	const all = [h, overlay].filter(Boolean);
	const total = (x) => x.counts.reduce((a, b) => a + b, 0) || 1;
	// Densities, so histograms with different n overlay fairly
	const m = Math.max(...all.flatMap((x) => x.counts.map((c) => c / total(x))));
	const x = (v) => ((v - h.min) / (h.max - h.min || 1)) * W;
	const draw = (g, col, op) => {
		const bw = W / g.counts.length;
		return g.counts
			.map((c, i) => {
				const hh = (height * c) / total(g) / (m || 1);
				const lo = g.min + i * g.width;
				return `<rect x="${(x(lo) / W) * W}" y="${height - hh}" width="${Math.max(1, (bw * (g.max - g.min)) / (h.max - h.min || 1) - 1)}" height="${hh}" fill="${col}" opacity="${op}"><title>[${fmt(lo, digits)}, ${fmt(lo + g.width, digits)}): ${c}</title></rect>`;
			})
			.join('');
	};
	return `<svg class="chart" viewBox="0 0 ${W} ${height + 18}">
	${draw(h, colour, overlay ? 0.6 : 0.9)}${overlay ? draw(overlay, overlayColour, 0.55) : ''}
	<line class="axis" x1="0" x2="${W}" y1="${height}" y2="${height}"/>
	${markers
		.map(
			(mk) =>
				`<line x1="${x(mk.x)}" x2="${x(mk.x)}" y1="0" y2="${height}" stroke="${mk.colour ?? '#fff'}" stroke-dasharray="3 3"/><text x="${x(mk.x) + 4}" y="10" style="fill:${mk.colour ?? '#fff'}">${esc(mk.label)}</text>`,
		)
		.join('')}
	<text x="0" y="${height + 13}">${fmt(h.min, digits)}</text>
	<text x="${W / 2}" y="${height + 13}" text-anchor="middle">${fmt((h.min + h.max) / 2, digits)}</text>
	<text x="${W}" y="${height + 13}" text-anchor="end">${fmt(h.max, digits)}</text>
	${labels ? `<text x="${W}" y="24" text-anchor="end">${labels}</text>` : ''}
	</svg>`;
}

/** Line chart of one or more series over the same x. */
export function line(
	series,
	{ width: W = 600, height = 140, yMin, yMax, xLabels } = {},
) {
	const n = Math.max(...series.map((s) => s.values.length));
	const lo = yMin ?? Math.min(...series.flatMap((s) => s.values));
	const hi = yMax ?? Math.max(...series.flatMap((s) => s.values));
	const x = (i) => (i / Math.max(1, n - 1)) * W;
	const y = (v) => height - ((v - lo) / (hi - lo || 1)) * height;
	return `<svg class="chart" viewBox="0 0 ${W} ${height + 18}">
	<line class="axis" x1="0" x2="${W}" y1="${height}" y2="${height}"/>
	${series
		.map(
			(s) =>
				`<polyline fill="none" stroke="${s.colour}" stroke-width="${s.width ?? 1.5}" points="${s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>${
					s.dots
						? s.values
								.map(
									(v, i) =>
										`<circle cx="${x(i)}" cy="${y(v)}" r="2.5" fill="${s.colour}"><title>${i + 1}: ${fmt(v, 4)}</title></circle>`,
								)
								.join('')
						: ''
				}`,
		)
		.join('')}
	<text x="0" y="10">${fmt(hi, 3)}</text><text x="0" y="${height - 2}">${fmt(lo, 3)}</text>
	${xLabels ? xLabels.map((l) => `<text x="${x(l.i)}" y="${height + 13}" text-anchor="middle">${esc(l.label)}</text>`).join('') : ''}
	${series.map((s, i) => `<text x="${W}" y="${12 + i * 12}" text-anchor="end" style="fill:${s.colour}">${esc(s.label ?? '')}</text>`).join('')}
	</svg>`;
}

/** Scatter for timelines, e.g. latency over a benchmark run. */
export function scatter(
	points,
	{
		width: W = 600,
		height = 160,
		colour = '#4fc3f7',
		xLabel = '',
		yLabel = '',
	} = {},
) {
	const xs = points.map((p) => p[0]);
	const ys = points.map((p) => p[1]);
	const xMax = Math.max(1, ...xs);
	const yMax = Math.max(1, ...ys);
	return `<svg class="chart" viewBox="0 0 ${W} ${height + 18}">
	<line class="axis" x1="0" x2="${W}" y1="${height}" y2="${height}"/>
	${points.map((p) => `<circle cx="${(p[0] / xMax) * W}" cy="${height - (p[1] / yMax) * height}" r="2" fill="${p[2] === 0 ? '#ff6b6b' : colour}" opacity="0.7"/>`).join('')}
	<text x="0" y="10">${fmt(yMax, 0)} ${esc(yLabel)}</text>
	<text x="${W}" y="${height + 13}" text-anchor="end">${fmt(xMax, 0)} ${esc(xLabel)}</text></svg>`;
}

/** Diverging blue/yellow colour for a value in [-1, 1]. */
export const diverging = (t) => {
	const v = Math.max(-1, Math.min(1, t));
	if (v >= 0)
		return [
			Math.round(20 + 235 * v),
			Math.round(20 + 209 * v),
			Math.round(30 - 30 * v),
		];
	return [
		Math.round(20 - 0 * v),
		Math.round(20 - 175 * v),
		Math.round(30 - 217 * v),
	];
};

/** Paints a vector as a grid on a canvas, scaled by its max magnitude. */
export function heatmap(canvas, vec, cols = 32) {
	const rows = Math.ceil(vec.length / cols);
	canvas.width = cols;
	canvas.height = rows;
	const ctx = canvas.getContext('2d');
	const img = ctx.createImageData(cols, rows);
	const m = Math.max(...vec.map(Math.abs)) || 1;
	vec.forEach((v, i) => {
		const [r, g, b] = diverging(v / m);
		img.data.set([r, g, b, 255], i * 4);
	});
	ctx.putImageData(img, 0, 0);
}

/** A small matrix as an HTML heat table. */
export function matrix(labels, values, { digits = 3, lo = 0, hi = 1 } = {}) {
	return `<table class="mono"><tr><th></th>${labels.map((l) => `<th class="num">${esc(l)}</th>`).join('')}</tr>${values
		.map(
			(row, i) =>
				`<tr><th>${esc(labels[i])}</th>${row
					.map((v) => {
						const t = (v - lo) / (hi - lo || 1);
						return `<td class="num" style="background:rgba(255,229,0,${Math.max(0, Math.min(1, t)) * 0.55})">${fmt(v, digits)}</td>`;
					})
					.join('')}</tr>`,
		)
		.join('')}</table>`;
}
