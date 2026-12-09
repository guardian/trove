import type { API } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import { embeddingModels, knnVector } from 'datastore/open-search-embeddings';
import { z } from 'zod';

const embeddingModel = 'marengo_3_0' satisfies keyof typeof embeddingModels;
const articleVector = knnVector(embeddingModels[embeddingModel]);

export const SearchField = z.enum([
	'headline',
	'standfirst',
	'headlineAndStandfirst',
	'bodyTextPreview',
]);
export type SearchField = z.infer<typeof SearchField>;

export const SimilarArticlesRequest = z.strictObject({
	articleId: z.string().trim().min(1),
	k: z.number().int().min(1).max(100).default(10),
	searchFields: z
		.tuple([SearchField])
		.default((): [SearchField] => ['headlineAndStandfirst']),
});
export type SimilarArticlesRequest = z.infer<typeof SimilarArticlesRequest>;

const vectorPath = (field: SearchField) =>
	`${field}.embeddings.${embeddingModel}`;

export class ArticleNotFoundError extends Error {
	constructor(articleId: string) {
		super(`Article not found: ${articleId}`);
		this.name = 'ArticleNotFoundError';
	}
}

export class MissingEmbeddingError extends Error {
	constructor(articleId: string, field: SearchField) {
		super(`Article ${articleId} has no valid ${field} embedding`);
		this.name = 'MissingEmbeddingError';
	}
}

/** Looks up the selected field's embedding by the article's OpenSearch ID. */
export const buildArticleLookupQuery = ({
	articleId,
	searchFields: [field],
}: SimilarArticlesRequest): API.Search_RequestBody => ({
	size: 1,
	_source: { includes: [vectorPath(field)] },
	query: { ids: { values: [articleId] } },
});

const fieldEmbedding = z.object({
	embeddings: z.object({ [embeddingModel]: articleVector }),
});

/** Extracts the requested vector, or throws if the article can't be searched from. */
export const extractArticleVector = (
	{ articleId, searchFields: [field] }: SimilarArticlesRequest,
	response: API.Search_ResponseBody,
): number[] => {
	const [hit] = response.hits.hits;
	if (!hit) {
		throw new ArticleNotFoundError(articleId);
	}

	const source = z.record(z.string(), z.unknown()).catch({}).parse(hit._source);
	const parsed = fieldEmbedding.safeParse(source[field]);
	if (!parsed.success) {
		throw new MissingEmbeddingError(articleId, field);
	}
	return parsed.data.embeddings[embeddingModel];
};

/** Searches the selected field, excluding the source article before ranking. */
export const buildSimilarArticlesQuery = (
	{ articleId, k, searchFields: [field] }: SimilarArticlesRequest,
	vector: number[],
): API.Search_RequestBody => ({
	size: k,
	_source: { excludes: ['*.embeddings'] },
	query: {
		knn: {
			[vectorPath(field)]: {
				vector,
				k,
				filter: { bool: { must_not: [{ ids: { values: [articleId] } }] } },
			},
		},
	},
});

const similarArticleHit = z.object({
	_id: z.string(),
	_score: z.number(),
	_source: z.object({ headline: z.object({ value: z.string() }) }),
});

export type SimilarArticle = { id: string; headline: string; score: number };

export const findSimilarArticles = async (
	client: AOSSClient,
	request: SimilarArticlesRequest,
): Promise<SimilarArticle[]> => {
	const index = articleIndices.v1.name;

	const { body: lookup } = await client.search({
		index,
		body: buildArticleLookupQuery(request),
	});
	const vector = extractArticleVector(request, lookup);

	const { body } = await client.search({
		index,
		body: buildSimilarArticlesQuery(request, vector),
	});
	return body.hits.hits.map((hit) => {
		const { _id, _score, _source } = similarArticleHit.parse(hit);
		return { id: _id, headline: _source.headline.value, score: _score };
	});
};
