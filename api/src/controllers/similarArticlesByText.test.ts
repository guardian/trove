import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articleIndices } from 'datastore/indices';
import { similarArticleSourceFields } from './lib/search.ts';
import {
	buildSimilarArticlesByTextRequest,
	SimilarArticlesByTextRequest,
} from './similarArticlesByText.ts';

const vector = Array<number>(512).fill(0.1);

void describe('SimilarArticlesByTextRequest', () => {
	void it('applies the base request defaults', () => {
		assert.deepEqual(
			SimilarArticlesByTextRequest.parse({ text: 'A headline' }),
			{
				text: 'A headline',
				k: 10,
				searchFields: ['headlineAndStandfirst'],
				filters: {},
				boosts: {},
			},
		);
	});
});

void describe('buildSimilarArticlesByTextRequest', () => {
	void it('searches the selected field with the given vector and filters', () => {
		const request = SimilarArticlesByTextRequest.parse({
			text: 'A headline',
			k: 5,
			searchFields: ['headline'],
			filters: { byline: 'A Reporter' },
		});
		assert.deepEqual(buildSimilarArticlesByTextRequest(request, vector), {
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
								},
							},
						},
					},
				},
			},
		});
	});

	void it('applies the boosts', () => {
		const request = SimilarArticlesByTextRequest.parse({
			text: 'A headline',
			boosts: { pillarId: { value: 'pillar/news', weight: 0.1 } },
		});
		const query = buildSimilarArticlesByTextRequest(request, vector).body
			?.query;
		assert.deepEqual(query?.bool?.should, [
			{
				constant_score: {
					filter: { term: { pillarId: 'pillar/news' } },
					boost: 0.1,
				},
			},
		]);
	});
});
