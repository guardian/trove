import type { API } from '@opensearch-project/opensearch';
import { errors } from '@opensearch-project/opensearch';
import { ArticleV1 } from 'datastore/article';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import type { embeddingModels } from 'datastore/open-search-embeddings';
import { z } from 'zod';
import { getLogger } from '../logger.ts';

const embeddingModel = 'marengo_3_0' satisfies keyof typeof embeddingModels;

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
	/**
	 * @todo we're starting off with just accepting one field, but at some point we will want to allow search across multiple
	 */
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
export const buildArticleLookupRequest = ({
	articleId,
	searchFields,
}: SimilarArticlesRequest): API.Get_Request => {
	const [field] = searchFields;
	return {
		index: articleIndices.v1.name,
		id: articleId,
		_source_includes: [vectorPath(field)],
	};
};

/** The `_source` returned by the article lookup, which includes only the selected field's embeddings. */
const articleLookupSource = (field: SearchField) => {
	const fieldSchema = ArticleV1.shape[field];
	const embeddedText =
		fieldSchema instanceof z.ZodOptional ? fieldSchema.unwrap() : fieldSchema;
	return z.object({ [field]: embeddedText.pick({ embeddings: true }) });
};

/** Extracts the requested vector, or throws if the article can't be searched from. */
export const extractArticleVector = (
	{ articleId, searchFields }: SimilarArticlesRequest,
	response: API.Get_ResponseBody,
): number[] => {
	const [field] = searchFields;
	const parsed = articleLookupSource(field).safeParse(response._source);
	const embeddings = parsed.data?.[field]?.embeddings;
	if (!embeddings) {
		throw new MissingEmbeddingError(articleId, field);
	}
	return embeddings[embeddingModel];
};

/** Searches the selected field, excluding the source article before ranking. */
export const buildSimilarArticlesRequest = (
	{ articleId, k, searchFields }: SimilarArticlesRequest,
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
					[vectorPath(field)]: {
						vector,
						k,
						filter: {
							bool: { must_not: [{ ids: { values: [articleId] } }] },
						},
					},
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

export const findSimilarArticles = async (
	client: AOSSClient,
	request: SimilarArticlesRequest,
): Promise<SimilarArticle[]> => {
	const articleLookupResponse = await client
		.get(buildArticleLookupRequest(request))
		.catch((error: unknown) => {
			if (error instanceof errors.ResponseError && error.statusCode === 404) {
				throw new ArticleNotFoundError(request.articleId);
			}
			throw error;
		});
	const vector = extractArticleVector(request, articleLookupResponse.body);

	const similarArticleResponse = await client.search(
		buildSimilarArticlesRequest(request, vector),
	);
	const results = similarArticleResponse.body.hits.hits.map((hit) => {
		const { _id, _score } = similarArticleHit.parse(hit);
		return { id: _id, similarityScore: _score };
	});
	getLogger().log({
		message: 'Found similar articles',
		articleId: request.articleId,
		searchFields: request.searchFields,
		k: request.k,
		resultCount: results.length,
		searchTookMs: similarArticleResponse.body.took,
	});
	return results;
};
