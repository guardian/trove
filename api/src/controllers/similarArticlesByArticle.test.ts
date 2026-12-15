import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { API } from '@opensearch-project/opensearch';
import { articleIndices } from 'datastore/indices';
import { similarArticleSourceFields } from './lib/search.ts';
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
	void it('applies the base request defaults', () => {
		assert.deepEqual(
			SimilarArticlesRequest.parse({ articleId: request.articleId }),
			{
				articleId: request.articleId,
				k: 10,
				searchFields: ['headlineAndStandfirst'],
				filters: {},
				boosts: {},
			},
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
	void it('searches the selected field with the given filters, excluding the source article', () => {
		const filtersRequest = SimilarArticlesRequest.parse({
			...request,
			filters: { byline: 'A Reporter' },
		});
		assert.deepEqual(buildSimilarArticlesRequest(filtersRequest, vector), {
			index: articleIndices.v1.name,
			body: {
				size: 5,
				_source: similarArticleSourceFields,
				query: {
					knn: {
						'headline.embeddings.marengo_3_0': {
							vector,
							k: 5,
							filter: {
								bool: {
									filter: [{ match_phrase: { byline: 'A Reporter' } }],
									must_not: [{ ids: { values: [request.articleId] } }],
								},
							},
						},
					},
				},
			},
		});
	});

	void it('applies the boosts', () => {
		const boostsRequest = SimilarArticlesRequest.parse({
			...request,
			boosts: { sectionId: { value: 'world', weight: 0.1 } },
		});
		const query = buildSimilarArticlesRequest(boostsRequest, vector).body
			?.query;
		assert.deepEqual(query?.bool?.should, [
			{
				constant_score: {
					filter: { term: { sectionId: 'world' } },
					boost: 0.1,
				},
			},
		]);
	});
});
