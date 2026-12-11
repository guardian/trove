import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { API } from '@opensearch-project/opensearch';
import { articleIndices } from 'datastore/indices';
import {
	buildArticleLookupRequest,
	buildSimilarArticlesRequest,
	extractArticleVector,
	MissingEmbeddingError,
	SimilarArticlesRequest,
} from './similarArticlesByArticle.ts';

const request = SimilarArticlesRequest.parse({
	articleId: 'world/2026/jan/01/a-headline',
	k: 5,
	searchFields: ['headline'],
});
const vector = Array<number>(512).fill(0.1);

const getResponse = (
	body: Partial<API.Get_ResponseBody> = {},
): API.Get_ResponseBody => ({
	_id: request.articleId,
	_index: articleIndices.v1.name,
	found: true,
	...body,
});

void describe('SimilarArticlesRequest', () => {
	const parseFilters = (filters: unknown) =>
		SimilarArticlesRequest.safeParse({ articleId: request.articleId, filters });

	void it('defaults to no filters', () => {
		assert.deepEqual(
			SimilarArticlesRequest.parse({ articleId: request.articleId }).filters,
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
				firstPublicationDate: {
					gte: '2026-01-31T00:00:00Z',
					lte: '2026-01-01T00:00:00Z',
				},
			},
		],
		['a date without a time', { firstPublicationDate: { gte: '2026-01-01' } }],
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

void describe('buildArticleLookupRequest', () => {
	void it('fetches only the selected field vector by id', () => {
		assert.deepEqual(buildArticleLookupRequest(request), {
			index: articleIndices.v1.name,
			id: request.articleId,
			_source_includes: ['headline.embeddings.marengo_3_0'],
		});
	});
});

void describe('extractArticleVector', () => {
	void it('returns the vector for the selected field', () => {
		const response = getResponse({
			_source: { headline: { embeddings: { marengo_3_0: vector } } },
		});

		assert.deepEqual(extractArticleVector(request, response), vector);
	});

	void it('returns the vector for an optional field', () => {
		const standfirstRequest = SimilarArticlesRequest.parse({
			articleId: request.articleId,
			searchFields: ['standfirst'],
		});
		const response = getResponse({
			_source: { standfirst: { embeddings: { marengo_3_0: vector } } },
		});

		assert.deepEqual(extractArticleVector(standfirstRequest, response), vector);
	});

	void it('throws MissingEmbeddingError when the document has no _source', () => {
		assert.throws(
			() => extractArticleVector(request, getResponse()),
			MissingEmbeddingError,
		);
	});

	for (const [name, source] of [
		['the field is missing', {}],
		['the vector is missing', { headline: { embeddings: {} } }],
		[
			'the vector has the wrong dimension',
			{ headline: { embeddings: { marengo_3_0: [0.1, 0.2] } } },
		],
		[
			'the vector has non-numbers',
			{ headline: { embeddings: { marengo_3_0: Array(512).fill(true) } } },
		],
	] as const) {
		void it(`throws MissingEmbeddingError when ${name}`, () => {
			assert.throws(
				() => extractArticleVector(request, getResponse({ _source: source })),
				MissingEmbeddingError,
			);
		});
	}
});

void describe('buildSimilarArticlesRequest', () => {
	const knnFilter = (filtersRequest: SimilarArticlesRequest) =>
		(
			buildSimilarArticlesRequest(filtersRequest, vector).body?.query?.knn?.[
				'headline.embeddings.marengo_3_0'
			] as { filter: unknown }
		).filter;

	const withFilters = (filters: unknown) =>
		SimilarArticlesRequest.parse({ ...request, filters });

	const mustNot = [{ ids: { values: [request.articleId] } }];

	for (const [name, filters, filter] of [
		[
			'a gte-only date range',
			{ firstPublicationDate: { gte: '2026-01-01T00:00:00Z' } },
			[{ range: { firstPublicationDate: { gte: '2026-01-01T00:00:00Z' } } }],
		],
		[
			'an lte-only date range',
			{ firstPublicationDate: { lte: '2026-01-31T23:59:59Z' } },
			[{ range: { firstPublicationDate: { lte: '2026-01-31T23:59:59Z' } } }],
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
				firstPublicationDate: {
					gte: '2026-01-01T00:00:00Z',
					lte: '2026-01-31T23:59:59Z',
				},
				byline: 'A Reporter',
				sectionId: ['environment', 'film'],
				pillarId: ['pillar/news', 'pillar/arts'],
			},
			[
				{
					range: {
						firstPublicationDate: {
							gte: '2026-01-01T00:00:00Z',
							lte: '2026-01-31T23:59:59Z',
						},
					},
				},
				{ match_phrase: { byline: 'A Reporter' } },
				{ terms: { sectionId: ['environment', 'film'] } },
				{ terms: { pillarId: ['pillar/news', 'pillar/arts'] } },
			],
		],
	] as const) {
		void it(`filters by ${name}`, () => {
			assert.deepEqual(knnFilter(withFilters(filters)), {
				bool: { filter, must_not: mustNot },
			});
		});
	}

	void it('adds no filter clauses for an empty date range', () => {
		assert.deepEqual(knnFilter(withFilters({ firstPublicationDate: {} })), {
			bool: { filter: [], must_not: mustNot },
		});
	});

	void it('searches the selected field, excluding the source article', () => {
		assert.deepEqual(buildSimilarArticlesRequest(request, vector), {
			index: articleIndices.v1.name,
			body: {
				size: 5,
				_source: false,
				query: {
					knn: {
						'headline.embeddings.marengo_3_0': {
							vector,
							k: 5,
							filter: {
								bool: {
									filter: [],
									must_not: [{ ids: { values: [request.articleId] } }],
								},
							},
						},
					},
				},
			},
		});
	});
});
