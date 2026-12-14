import type {
	API as AOSSApi,
	Types as AOSSTypes,
} from '@opensearch-project/opensearch';
import { articleIndices } from 'datastore/indices';
import type { embeddingModels } from 'datastore/open-search-embeddings';
import { z } from 'zod';
import type {
	BaseSimilarArticlesRequest,
	SearchField,
	SearchFilters,
} from './request.ts';

export const embeddingModel =
	'marengo_3_0' satisfies keyof typeof embeddingModels;

export const vectorPath = (field: SearchField) =>
	`${field}.embeddings.${embeddingModel}`;

export const buildFilterClauses = ({
	webPublicationDate,
	byline,
	sectionId,
	pillarId,
}: SearchFilters): AOSSTypes.Common_QueryDsl.QueryContainer[] => {
	const clauses: AOSSTypes.Common_QueryDsl.QueryContainer[] = [];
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

/** Searches the selected field for the articles nearest to the given vector, applying any filters before ranking. */
export const buildKnnSearchRequest = (
	{ k, searchFields, filters }: BaseSimilarArticlesRequest,
	vector: number[],
	{ mustNot }: { mustNot?: AOSSTypes.Common_QueryDsl.QueryContainer[] } = {},
): AOSSApi.Search_Request => {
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
								...(mustNot && { must_not: mustNot }),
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

export const parseSimilarArticleHits = (
	response: AOSSApi.Search_ResponseBody,
): SimilarArticle[] =>
	response.hits.hits.map((hit) => {
		const { _id, _score } = similarArticleHit.parse(hit);
		return { id: _id, similarityScore: _score };
	});
