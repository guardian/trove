import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BaseSimilarArticlesRequest, SearchBoosts } from './request.ts';

void describe('BaseSimilarArticlesRequest', () => {
	const parseFilters = (filters: unknown) =>
		BaseSimilarArticlesRequest.safeParse({ filters });

	void it('defaults to no filters', () => {
		assert.deepEqual(BaseSimilarArticlesRequest.parse({}).filters, {});
	});

	void it('defaults to no boosts', () => {
		assert.deepEqual(BaseSimilarArticlesRequest.parse({}).boosts, {});
	});

	void it('trims the byline', () => {
		assert.deepEqual(parseFilters({ byline: '  A Reporter ' }).data?.filters, {
			byline: 'A Reporter',
		});
	});

	for (const [name, filters] of [
		['an unknown filter', { section: ['world'] }],
		[
			'a reversed date range',
			{
				webPublicationDate: {
					gte: '2026-01-31T00:00:00Z',
					lte: '2026-01-01T00:00:00Z',
				},
			},
		],
		['a date without a time', { webPublicationDate: { gte: '2026-01-01' } }],
		['a blank byline', { byline: '  ' }],
		['a blank section ID', { sectionId: ['  '] }],
		['a blank pillar ID', { pillarId: ['  '] }],
	] as const) {
		void it(`rejects ${name}`, () => {
			assert.equal(parseFilters(filters).success, false);
		});
	}

	void it('trims section and pillar IDs', () => {
		assert.deepEqual(
			parseFilters({
				sectionId: [' environment '],
				pillarId: [' pillar/news '],
			}).data?.filters,
			{ sectionId: ['environment'], pillarId: ['pillar/news'] },
		);
	});
});

void describe('SearchBoosts', () => {
	void it('accepts every boost', () => {
		const boosts = {
			webPublicationDate: {
				origin: '2026-01-01T00:00:00Z',
				weight: 0.1,
				scaleDays: 30,
			},
			sectionId: { value: 'world', weight: 0.05 },
			pillarId: { value: 'pillar/news', weight: 1 },
		};
		assert.deepEqual(SearchBoosts.parse(boosts), boosts);
	});

	void it('trims section and pillar values', () => {
		assert.deepEqual(
			SearchBoosts.parse({
				sectionId: { value: ' world ', weight: 0.1 },
				pillarId: { value: ' pillar/news ', weight: 0.1 },
			}),
			{
				sectionId: { value: 'world', weight: 0.1 },
				pillarId: { value: 'pillar/news', weight: 0.1 },
			},
		);
	});

	const date = { origin: '2026-01-01T00:00:00Z', weight: 0.1, scaleDays: 30 };
	for (const [name, boosts] of [
		['an unknown boost', { byline: { value: 'A Reporter', weight: 0.1 } }],
		['a missing weight', { sectionId: { value: 'world' } }],
		['a missing value', { sectionId: { weight: 0.1 } }],
		['a blank value', { pillarId: { value: '  ', weight: 0.1 } }],
		[
			'a missing origin',
			{ webPublicationDate: { weight: 0.1, scaleDays: 30 } },
		],
		[
			'an origin without a time',
			{ webPublicationDate: { ...date, origin: '2026-01-01' } },
		],
		[
			'a missing scaleDays',
			{ webPublicationDate: { ...date, scaleDays: undefined } },
		],
		['a zero weight', { sectionId: { value: 'world', weight: 0 } }],
		['a weight above 1', { pillarId: { value: 'pillar/news', weight: 1.5 } }],
		[
			'a fractional scaleDays',
			{ webPublicationDate: { ...date, scaleDays: 1.5 } },
		],
		[
			'an unknown boost option',
			{ sectionId: { value: 'world', weight: 0.1, scale: 2 } },
		],
	] as const) {
		void it(`rejects ${name}`, () => {
			assert.equal(SearchBoosts.safeParse(boosts).success, false);
		});
	}
});
