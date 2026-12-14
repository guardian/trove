import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { API as AOSSApi } from '@opensearch-project/opensearch';
import { articleIndices } from 'datastore/indices';
import { BaseSimilarArticlesRequest, SearchFilters } from './request.ts';
import {
	buildBoostClauses,
	buildFilterClauses,
	buildKnnSearchRequest,
	parseSimilarArticleHits,
	similarArticleSourceFields,
} from './search.ts';

const request = BaseSimilarArticlesRequest.parse({
	k: 5,
	searchFields: ['headline'],
});
const vector = Array<number>(512).fill(0.1);

void describe('buildFilterClauses', () => {
	for (const [name, filters, clauses] of [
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
			assert.deepEqual(
				buildFilterClauses(SearchFilters.parse(filters)),
				clauses,
			);
		});
	}

	void it('adds no filter clauses for an empty date range', () => {
		assert.deepEqual(buildFilterClauses({ webPublicationDate: {} }), []);
	});
});

void describe('buildKnnSearchRequest', () => {
	const knnSearchRequest = (bool: object) => ({
		index: articleIndices.v1.name,
		body: {
			size: 5,
			_source: similarArticleSourceFields,
			query: {
				knn: {
					'headline.embeddings.marengo_3_0': {
						vector,
						k: 5,
						filter: { bool },
					},
				},
			},
		},
	});

	void it('searches the selected field with the given vector', () => {
		assert.deepEqual(
			buildKnnSearchRequest(request, vector),
			knnSearchRequest({ filter: [] }),
		);
	});

	void it('applies the filters', () => {
		const filtersRequest = BaseSimilarArticlesRequest.parse({
			...request,
			filters: { byline: 'A Reporter' },
		});
		assert.deepEqual(
			buildKnnSearchRequest(filtersRequest, vector),
			knnSearchRequest({
				filter: [{ match_phrase: { byline: 'A Reporter' } }],
			}),
		);
	});

	void it('excludes the mustNot clauses', () => {
		const mustNot = [{ ids: { values: ['an-article'] } }];
		assert.deepEqual(
			buildKnnSearchRequest(request, vector, { mustNot }),
			knnSearchRequest({ filter: [], must_not: mustNot }),
		);
	});

	void it('adds the boost clauses to the score of a wider candidate pool', () => {
		const boostClauses = [
			{
				constant_score: {
					filter: { term: { sectionId: 'world' } },
					boost: 0.1,
				},
			},
		];
		assert.deepEqual(buildKnnSearchRequest(request, vector, { boostClauses }), {
			index: articleIndices.v1.name,
			body: {
				size: 5,
				_source: similarArticleSourceFields,
				query: {
					bool: {
						must: [
							{
								knn: {
									'headline.embeddings.marengo_3_0': {
										vector,
										k: 100,
										filter: { bool: { filter: [] } },
									},
								},
							},
						],
						should: boostClauses,
					},
				},
			},
		});
	});

	void it('is unchanged by empty boost clauses', () => {
		assert.deepEqual(
			buildKnnSearchRequest(request, vector, { boostClauses: [] }),
			knnSearchRequest({ filter: [] }),
		);
	});
});

void describe('buildBoostClauses', () => {
	void it('builds a clause for each boost', () => {
		assert.deepEqual(
			buildBoostClauses({
				webPublicationDate: {
					origin: '2026-01-01T00:00:00Z',
					weight: 0.2,
					scaleDays: 14,
				},
				sectionId: { value: 'world', weight: 0.1 },
				pillarId: { value: 'pillar/news', weight: 0.05 },
			}),
			[
				{
					function_score: {
						functions: [
							{
								gauss: {
									webPublicationDate: {
										origin: '2026-01-01T00:00:00Z',
										scale: '14d',
										decay: 0.5,
									},
								},
								weight: 0.2,
							},
						],
						boost_mode: 'replace',
					},
				},
				{
					constant_score: {
						filter: { term: { sectionId: 'world' } },
						boost: 0.1,
					},
				},
				{
					constant_score: {
						filter: { term: { pillarId: 'pillar/news' } },
						boost: 0.05,
					},
				},
			],
		);
	});

	void it('builds no clauses without boosts', () => {
		assert.deepEqual(buildBoostClauses({}), []);
	});
});

void describe('parseSimilarArticleHits', () => {
	void it('flattens each hit and its display fields', () => {
		const hit = {
			_id: 'world/2026/jan/01/a-headline',
			_score: 0.9,
			_source: {
				headline: { value: 'A headline' },
				byline: 'A Writer',
				articleType: 'article',
				sectionId: 'world',
				wordCount: 800,
				webPublicationDate: '2026-01-01T10:00:00.000Z',
				firstPublicationDate: '2026-01-01T09:00:00.000Z',
				toneTagIds: ['tone/news'],
				keywordTagIds: ['world/world'],
			},
		};

		assert.deepEqual(
			parseSimilarArticleHits({
				hits: { hits: [hit] },
			} as AOSSApi.Search_ResponseBody),
			[
				{
					id: 'world/2026/jan/01/a-headline',
					similarityScore: 0.9,
					headline: 'A headline',
					standfirst: undefined,
					byline: 'A Writer',
					articleType: 'article',
					sectionId: 'world',
					pillarId: undefined,
					wordCount: 800,
					webPublicationDate: '2026-01-01T10:00:00.000Z',
					firstPublicationDate: '2026-01-01T09:00:00.000Z',
					toneTagIds: ['tone/news'],
					keywordTagIds: ['world/world'],
				},
			],
		);
	});
});
