import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { capiParams, type Coverage, coverageFrom } from './baseline.ts';

const days = (from: string, n: number, count: number) =>
	Array.from({ length: n }, (_, i) => ({
		day: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
		count,
	}));

void describe('coverageFrom', () => {
	const types = [
		{ type: 'article', count: 10_000 },
		{ type: 'liveblog', count: 5 },
	];

	void it('ignores stray old articles, a thin today and rare types', () => {
		const c = coverageFrom(
			[
				{ day: '2019-03-01', count: 1 },
				{ day: '2020-12-14', count: 1 },
				...days('2021-01-01', 30, 200),
				{ day: '2021-01-31', count: 3 },
			],
			types,
			'2021-01-31T00:30:00.000Z',
		);
		assert.ok(c);
		assert.equal(c.from, '2021-01-01T00:00:00Z');
		assert.equal(c.to, '2021-01-31T00:30:00.000Z');
		assert.deepEqual(c.types, ['article']);
		assert.equal(c.strayDays, 2);
	});

	void it('stops at a gap in the backfill', () => {
		const c = coverageFrom(
			[...days('2021-01-01', 10, 200), ...days('2021-02-01', 10, 200)],
			types,
			'2021-02-10T12:00:00.000Z',
		);
		assert.equal(c?.from, '2021-02-01T00:00:00Z');
	});
});

void describe('capiParams', () => {
	const cov: Coverage = {
		from: '2021-01-01T00:00:00Z',
		to: '2026-12-15T12:00:00.000Z',
		types: ['article'],
		articlesInRange: 1,
		total: 1,
		strayDays: 0,
	};

	void it('maps the filters CAPI can express and lists the rest', () => {
		const r = capiParams('rates', cov, {
			fields: {
				sectionId: { include: ['business', 'money'], exclude: ['world'] },
				keywordTagIds: { include: ['a/b', 'c/d'], all: true },
				toneTagIds: { exclude: ['tone/comment'] },
				webPublicationDate: { gte: '2026-01-01', lte: '2027-06-01' },
				byline: 'Larry',
			},
			exists: { standfirst: true },
		});
		assert.equal(r.params.section, 'business|money,-world');
		assert.equal(r.params.tag, 'a/b,c/d,-tone/comment');
		assert.equal(r.params['from-date'], '2026-01-01T00:00:00Z');
		assert.equal(r.params['to-date'], cov.to);
		assert.equal(r.params.type, 'article');
		assert.deepEqual(r.unapplied, ['Byline', 'standfirst present/missing']);
		assert.equal(r.empty, false);
	});

	void it('is empty when the filters exclude everything Trove has', () => {
		assert.equal(
			capiParams('x', cov, {
				fields: { articleType: { include: ['liveblog'] } },
			}).empty,
			true,
		);
		assert.equal(
			capiParams('x', cov, {
				fields: { webPublicationDate: { lte: '2020-01-01' } },
			}).empty,
			true,
		);
	});
});
