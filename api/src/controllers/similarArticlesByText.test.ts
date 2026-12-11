import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { articleIndices } from 'datastore/indices';
import {
	buildSimilarArticlesByTextRequest,
	SimilarArticlesByTextRequest,
} from './similarArticlesByText.ts';

void describe('buildSimilarArticlesByTextRequest', () => {
	void it('searches the selected field with the given vector', () => {
		const request = SimilarArticlesByTextRequest.parse({
			text: 'A headline',
			k: 5,
			searchFields: ['headline'],
		});
		const vector = Array<number>(512).fill(0.1);

		assert.deepEqual(buildSimilarArticlesByTextRequest(request, vector), {
			index: articleIndices.v1.name,
			body: {
				size: 5,
				_source: false,
				query: {
					knn: {
						'headline.embeddings.marengo_3_0': { vector, k: 5 },
					},
				},
			},
		});
	});
});
