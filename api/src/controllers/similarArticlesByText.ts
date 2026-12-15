import type { API as AOSSApi } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { embedText } from 'shared/marengo';
import { z } from 'zod';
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
	const vector = await embedText(request.text);

	const similarArticleResponse = await client.search(
		buildSimilarArticlesByTextRequest(request, vector),
	);
	return parseSimilarArticleHits(similarArticleResponse.body);
};
