import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BaseSimilarArticlesRequest } from './request.ts';

void describe('BaseSimilarArticlesRequest', () => {
	const parseFilters = (filters: unknown) =>
		BaseSimilarArticlesRequest.safeParse({ filters });

	void it('defaults to no filters', () => {
		assert.deepEqual(BaseSimilarArticlesRequest.parse({}).filters, {});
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
