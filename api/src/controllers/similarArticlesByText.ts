import type { API } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import { embedText } from 'datastore/marengo';
import type { embeddingModels } from 'datastore/open-search-embeddings';
import { z } from 'zod';

const embeddingModel = 'marengo_3_0' satisfies keyof typeof embeddingModels;

export const SearchField = z.enum([
	'headline',
	'standfirst',
	'headlineAndStandfirst',
	'bodyTextPreview',
]);
export type SearchField = z.infer<typeof SearchField>;

export const SimilarArticlesByTextRequest = z.strictObject({
	text: z.string().trim().min(1),
	k: z.number().int().min(1).max(100).default(10),
	/**
	 * @todo we're starting off with just accepting one field, but at some point we will want to allow search across multiple
	 */
	searchFields: z
		.tuple([SearchField])
		.default((): [SearchField] => ['headlineAndStandfirst']),
});
export type SimilarArticlesByTextRequest = z.infer<
	typeof SimilarArticlesByTextRequest
>;

const vectorPath = (field: SearchField) =>
	`${field}.embeddings.${embeddingModel}`;

/** Searches the selected field for the articles nearest to the given vector. */
export const buildSimilarArticlesByTextRequest = (
	{ k, searchFields }: SimilarArticlesByTextRequest,
	vector: number[],
): API.Search_Request => {
	const [field] = searchFields;
	return {
		index: articleIndices.v1.name,
		body: {
			size: k,
			_source: false,
			query: {
				knn: {
					[vectorPath(field)]: { vector, k },
				},
			},
		},
	};
};

const similarArticleHit = z.object({
	_id: z.string(),
	_score: z.number(),
});

export type SimilarArticle = { id: string; similarityScore: number };

export const findSimilarArticlesByText = async (
	client: AOSSClient,
	request: SimilarArticlesByTextRequest,
): Promise<SimilarArticle[]> => {
	const vector = await embedText(request.text);

	const similarArticleResponse = await client.search(
		buildSimilarArticlesByTextRequest(request, vector),
	);
	return similarArticleResponse.body.hits.hits.map((hit) => {
		const { _id, _score } = similarArticleHit.parse(hit);
		return { id: _id, similarityScore: _score };
	});
};
