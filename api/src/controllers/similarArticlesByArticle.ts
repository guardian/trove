import type { API as AOSSApi } from '@opensearch-project/opensearch';
import { errors } from '@opensearch-project/opensearch';
import { ArticleV1 } from 'datastore/article';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import { z } from 'zod';
import { getLogger } from '../logger.ts';
import type { SearchField } from './lib/request.ts';
import { BaseSimilarArticlesRequest, NonEmptyString } from './lib/request.ts';
import type { SimilarArticle } from './lib/search.ts';
import {
	buildKnnSearchRequest,
	embeddingModel,
	parseSimilarArticleHits,
	vectorPath,
} from './lib/search.ts';

export const SimilarArticlesRequest = z.strictObject({
	...BaseSimilarArticlesRequest.shape,
	articleId: NonEmptyString,
});
export type SimilarArticlesRequest = z.infer<typeof SimilarArticlesRequest>;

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
}: SimilarArticlesRequest): AOSSApi.Get_Request => {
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
	response: AOSSApi.Get_ResponseBody,
): number[] => {
	const [field] = searchFields;
	const parsed = articleLookupSource(field).safeParse(response._source);
	const embeddings = parsed.data?.[field]?.embeddings;
	if (!embeddings) {
		throw new MissingEmbeddingError(articleId, field);
	}
	return embeddings[embeddingModel];
};

/** Searches the selected field, applying any filters and boosts and excluding the source article before ranking. */
export const buildSimilarArticlesRequest = (
	request: SimilarArticlesRequest,
	vector: number[],
): AOSSApi.Search_Request =>
	buildKnnSearchRequest(request, vector, {
		mustNot: [{ ids: { values: [request.articleId] } }],
	});

export const findSimilarArticles = async (
	client: AOSSClient,
	request: SimilarArticlesRequest,
): Promise<SimilarArticle[]> => {
	const { articleId, k, searchFields } = request;
	const logger = getLogger();

	logger.log({
		message: 'Finding similar articles',
		articleId,
		k,
		searchFields,
	});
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
	const results = parseSimilarArticleHits(similarArticleResponse.body);

	logger.log({
		message: 'Found similar articles',
		articleId: request.articleId,
		searchFields: request.searchFields,
		k: request.k,
		resultCount: results.length,
		searchTookMs: similarArticleResponse.body.took,
	});

	return results;
};
