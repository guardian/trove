import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articleIndices } from 'datastore/indices';
import {
	buildSimilarArticlesByTextRequest,
	SimilarArticlesByTextRequest,
} from './similarArticlesByText.ts';

const request = SimilarArticlesByTextRequest.parse({
	text: 'A headline',
	k: 5,
	searchFields: ['headline'],
});
const vector = Array<number>(512).fill(0.1);

void describe('SimilarArticlesByTextRequest', () => {
	const parseFilters = (filters: unknown) =>
		SimilarArticlesByTextRequest.safeParse({ text: request.text, filters });

	void it('defaults to no filters', () => {
		assert.deepEqual(
			SimilarArticlesByTextRequest.parse({ text: request.text }).filters,
			{},
		);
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

void describe('buildSimilarArticlesByTextRequest', () => {
	const knnFilter = (filtersRequest: SimilarArticlesByTextRequest) =>
		(
			buildSimilarArticlesByTextRequest(filtersRequest, vector).body?.query
				?.knn?.['headline.embeddings.marengo_3_0'] as { filter: unknown }
		).filter;

	const withFilters = (filters: unknown) =>
		SimilarArticlesByTextRequest.parse({ ...request, filters });

	for (const [name, filters, filter] of [
		[
			'a gte-only date range',
			{ webPublicationDate: { gte: '2026-01-01T00:00:00Z' } },
			[{ range: { webPublicationDate: { gte: '2026-01-01T00:00:00Z' } } }],
		],
		[
			'an lte-only date range',
			{ webPublicationDate: { lte: '2026-01-31T23:59:59Z' } },
			[{ range: { webPublicationDate: { lte: '2026-01-31T23:59:59Z' } } }],
		],
		[
			'a byline',
			{ byline: 'A Reporter' },
			[{ match_phrase: { byline: 'A Reporter' } }],
		],
		[
			'section IDs',
			{ sectionId: ['environment', 'film'] },
			[{ terms: { sectionId: ['environment', 'film'] } }],
		],
		[
			'pillar IDs',
			{ pillarId: ['pillar/news', 'pillar/arts'] },
			[{ terms: { pillarId: ['pillar/news', 'pillar/arts'] } }],
		],
		[
			'all filters',
			{
				webPublicationDate: { gte: '2026-01-01T00:00:00Z' },
				byline: 'A Reporter',
				sectionId: ['environment'],
				pillarId: ['pillar/news'],
			},
			[
				{ range: { webPublicationDate: { gte: '2026-01-01T00:00:00Z' } } },
				{ match_phrase: { byline: 'A Reporter' } },
				{ terms: { sectionId: ['environment'] } },
				{ terms: { pillarId: ['pillar/news'] } },
			],
		],
	] as const) {
		void it(`filters by ${name}`, () => {
			assert.deepEqual(knnFilter(withFilters(filters)), { bool: { filter } });
		});
	}

	void it('adds no filter clauses for an empty date range', () => {
		assert.deepEqual(knnFilter(withFilters({ webPublicationDate: {} })), {
			bool: { filter: [] },
		});
	});

	void it('searches the selected field with the given vector', () => {
		assert.deepEqual(buildSimilarArticlesByTextRequest(request, vector), {
			index: articleIndices.v1.name,
			body: {
				size: 5,
				_source: false,
				query: {
					knn: {
						'headline.embeddings.marengo_3_0': {
							vector,
							k: 5,
							filter: { bool: { filter: [] } },
						},
					},
				},
			},
		});
	});
});
