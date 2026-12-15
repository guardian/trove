/**
 * Writes a static snapshot of the Map tab (the layout, regions and thumbnails, but no vectors) for the API's demo site,
 * which serves it to `/demo/map.html` behind the API key. Run with `npm run snapshot:map -w demo`, with the demo's PROD
 * Janus credentials in the `capi` profile. It writes `api/snapshots/map.json`, which the local API serves, and
 * `scripts/upload-demo-snapshot.sh` uploads. See demo/README.md.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { atlas, atlasProgress } from './atlas.ts';
import { capiInfo } from './capi.ts';
import { config } from './config.ts';
import { getClient } from './os.ts';

const out =
	process.env.MAP_SNAPSHOT_OUT ??
	resolve(import.meta.dirname, '../../api/snapshots/map.json');
const params = { n: Number(process.env.MAP_SNAPSHOT_SIZE ?? 10_000) };
// Most thumbnails are on this host, so it's dropped to keep the file small. The page adds it back.
const THUMBNAIL_HOST = 'https://media.guim.co.uk/';

const round = (n: number) => Math.round(n * 1e5) / 1e5;

const poll = setInterval(() => {
	const p = atlasProgress(params);
	if (p) {
		console.log(`${p.stage} ${p.done}/${p.total}`);
	}
}, 5_000);
const map = await atlas(params).finally(() => clearInterval(poll));

console.log(`Fetching thumbnails for ${map.points.length} articles from CAPI`);
const capi = await capiInfo(map.points.map((p) => p.id));
const withThumbnail = Object.values(capi).filter((c) => c.thumbnail).length;
console.log(`${withThumbnail} have thumbnails`);

const sections = [...new Set(map.points.map((p) => p.sectionId ?? ''))];
const pillars = [...new Set(map.points.map((p) => p.pillarId ?? ''))];
const dates = map.points
	.flatMap((p) => (p.webPublicationDate ? [p.webPublicationDate] : []))
	.sort();
const regions = (rs: typeof map.regions) =>
	rs.map((r) => ({ ...r, x: round(r.x), y: round(r.y) }));

const snapshot = {
	builtAt: map.builtAt,
	stage: config.stage,
	index: config.index,
	field: map.field,
	params: JSON.parse(map.key) as unknown,
	published: { oldest: dates[0], newest: dates.at(-1) },
	sections,
	pillars,
	columns: [
		'id',
		'headline',
		'section',
		'pillar',
		'webPublicationDate',
		'x',
		'y',
		'region',
		'subregion',
		'thumbnail',
	],
	regions: regions(map.regions),
	subregions: regions(map.subregions),
};
const rows = map.points.map((p) =>
	JSON.stringify([
		p.id,
		p.headline,
		sections.indexOf(p.sectionId ?? ''),
		pillars.indexOf(p.pillarId ?? ''),
		p.webPublicationDate ?? '',
		round(p.x),
		round(p.y),
		p.region,
		p.subregion,
		capi[p.id]?.thumbnail?.replace(THUMBNAIL_HOST, '') ?? '',
	]),
);
// One point per line, so the file stays readable
const json = `${JSON.stringify(snapshot).slice(0, -1)},"points":[\n${rows.join(',\n')}\n]}\n`;

await mkdir(dirname(out), { recursive: true });
await writeFile(out, json);
console.log(
	`Wrote ${map.points.length} articles (${(json.length / 1e6).toFixed(1)} MB) to ${out}`,
);
await (await getClient()).close();
