import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { API } from '@opensearch-project/opensearch';
import {
	ArticleNotFoundError,
	buildArticleLookupQuery,
	buildSimilarArticlesQuery,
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

const searchResponse = (
	hits: API.Search_ResponseBody['hits']['hits'],
): API.Search_ResponseBody =>
	({ hits: { hits } }) as unknown as API.Search_ResponseBody;

void describe('buildArticleLookupQuery', () => {
	void it('fetches only the selected field vector by id', () => {
		assert.deepEqual(buildArticleLookupQuery(request), {
			size: 1,
			_source: { includes: ['headline.embeddings.marengo_3_0'] },
			query: { ids: { values: [request.articleId] } },
		});
	});
});

void describe('extractArticleVector', () => {
	void it('returns the vector for the selected field', () => {
		const response = searchResponse([
			{ _source: { headline: { embeddings: { marengo_3_0: vector } } } },
		]);

		assert.deepEqual(extractArticleVector(request, response), vector);
	});

	void it('returns the vector for an optional field', () => {
		const standfirstRequest = SimilarArticlesRequest.parse({
			articleId: request.articleId,
			searchFields: ['standfirst'],
		});
		const response = searchResponse([
			{ _source: { standfirst: { embeddings: { marengo_3_0: vector } } } },
		]);

		assert.deepEqual(extractArticleVector(standfirstRequest, response), vector);
	});

	void it('throws MissingEmbeddingError when the hit has no _source', () => {
		assert.throws(
			() => extractArticleVector(request, searchResponse([{}])),
			MissingEmbeddingError,
		);
	});

	void it('throws ArticleNotFoundError when there are no hits', () => {
		assert.throws(
			() => extractArticleVector(request, searchResponse([])),
			ArticleNotFoundError,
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
				() =>
					extractArticleVector(request, searchResponse([{ _source: source }])),
				MissingEmbeddingError,
			);
		});
	}
});

void describe('buildSimilarArticlesQuery', () => {
	void it('searches the selected field, excluding the source article', () => {
		assert.deepEqual(buildSimilarArticlesQuery(request, vector), {
			size: 5,
			_source: { excludes: ['*.embeddings'] },
			query: {
				knn: {
					'headline.embeddings.marengo_3_0': {
						vector,
						k: 5,
						filter: {
							bool: {
								must_not: [{ ids: { values: [request.articleId] } }],
							},
						},
					},
				},
			},
		});
	});
});
