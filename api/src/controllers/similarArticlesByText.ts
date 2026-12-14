import type { API as AOSSApi } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { embedText } from 'shared/marengo';
import { z } from 'zod';
import { getLogger } from '../logger.ts';
import { BaseSimilarArticlesRequest, NonEmptyString } from './lib/request.ts';
import type { SimilarArticle } from './lib/search.ts';
import {
	buildKnnSearchRequest,
	parseSimilarArticleHits,
} from './lib/search.ts';

export const SimilarArticlesByTextRequest = z.strictObject({
	...BaseSimilarArticlesRequest.shape,
	text: NonEmptyString,
});
export type SimilarArticlesByTextRequest = z.infer<
	typeof SimilarArticlesByTextRequest
>;

/** Searches the selected field for the articles nearest to the given vector, applying any filters and boosts. */
export const buildSimilarArticlesByTextRequest = (
	request: SimilarArticlesByTextRequest,
	vector: number[],
): AOSSApi.Search_Request => buildKnnSearchRequest(request, vector);

export const findSimilarArticlesByText = async (
	client: AOSSClient,
	request: SimilarArticlesByTextRequest,
): Promise<SimilarArticle[]> => {
	const logger = getLogger();
	const { text, k, searchFields } = request;
	logger.log({
		message: 'Finding similar articles by text',
		textLength: text.length,
		k,
		searchFields,
	});
	const vector = await embedText(request.text);

	const similarArticleResponse = await client.search(
		buildSimilarArticlesByTextRequest(request, vector),
	);
	const results = parseSimilarArticleHits(similarArticleResponse.body);

	logger.log({
		message: 'Found similar articles by text',
		textLength: request.text.length,
		searchFields: request.searchFields,
		k: request.k,
		resultCount: results.length,
		searchTookMs: similarArticleResponse.body.took,
	});

	return results;
};
