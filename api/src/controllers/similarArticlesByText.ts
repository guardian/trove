import type { API, Types } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import type { embeddingModels } from 'datastore/open-search-embeddings';
import { embedText } from 'shared/marengo';
import { z } from 'zod';

const embeddingModel = 'marengo_3_0' satisfies keyof typeof embeddingModels;

export const SearchField = z.enum([
	'headline',
	'standfirst',
	'headlineAndStandfirst',
	'bodyTextPreview',
]);
export type SearchField = z.infer<typeof SearchField>;

/** Inclusive bounds, matching the `date` type of the article's timestamp fields. */
const DateTimeRange = z
	.strictObject({
		gte: z.iso.datetime().optional(),
		lte: z.iso.datetime().optional(),
	})
	.refine(
		({ gte, lte }) => !gte || !lte || Date.parse(gte) <= Date.parse(lte),
		'Date range start must not be after its end',
	);

export const SearchFilters = z.strictObject({
	webPublicationDate: DateTimeRange.optional(),
	byline: z.string().trim().min(1).optional(),
	sectionId: z.array(z.string().trim().min(1)).optional(),
	pillarId: z.array(z.string().trim().min(1)).optional(),
});
export type SearchFilters = z.infer<typeof SearchFilters>;

export const SimilarArticlesByTextRequest = z.strictObject({
	text: z.string().trim().min(1),
	k: z.number().int().min(1).max(100).default(10),
	/**
	 * @todo we're starting off with just accepting one field, but at some point we will want to allow search across multiple
	 */
	searchFields: z
		.tuple([SearchField])
		.default((): [SearchField] => ['headlineAndStandfirst']),
	filters: SearchFilters.default({}),
});
export type SimilarArticlesByTextRequest = z.infer<
	typeof SimilarArticlesByTextRequest
>;

const vectorPath = (field: SearchField) =>
	`${field}.embeddings.${embeddingModel}`;

const buildFilterClauses = ({
	webPublicationDate,
	byline,
	sectionId,
	pillarId,
}: SearchFilters): Types.Common_QueryDsl.QueryContainer[] => {
	const clauses: Types.Common_QueryDsl.QueryContainer[] = [];
	if (webPublicationDate?.gte || webPublicationDate?.lte) {
		clauses.push({ range: { webPublicationDate } });
	}
	if (byline) {
		clauses.push({ match_phrase: { byline } });
	}
	if (sectionId?.length) {
		clauses.push({ terms: { sectionId } });
	}
	if (pillarId?.length) {
		clauses.push({ terms: { pillarId } });
	}
	return clauses;
};

/** Searches the selected field for the articles nearest to the given vector. */
export const buildSimilarArticlesByTextRequest = (
	{ k, searchFields, filters }: SimilarArticlesByTextRequest,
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
							bool: {
								filter: buildFilterClauses(filters),
							},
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
