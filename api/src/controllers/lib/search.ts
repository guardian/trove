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
			_source: similarArticleSourceFields,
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

/** The `_source` fields returned with each similar article, so callers can display them without calling CAPI. */
export const similarArticleSourceFields = [
	'headline.value',
	'standfirst.value',
	'byline',
	'articleType',
	'sectionId',
	'pillarId',
	'wordCount',
	'webPublicationDate',
	'firstPublicationDate',
	'toneTagIds',
	'keywordTagIds',
];

const similarArticleHit = z.object({
	_id: z.string(),
	_score: z.number(),
	_source: z.object({
		headline: z.object({ value: z.string() }),
		standfirst: z.object({ value: z.string() }).optional(),
		byline: z.string().optional(),
		articleType: z.enum(['article', 'liveblog']),
		sectionId: z.string(),
		pillarId: z.string().optional(),
		wordCount: z.number(),
		webPublicationDate: z.iso.datetime(),
		firstPublicationDate: z.iso.datetime(),
		toneTagIds: z.array(z.string()),
		keywordTagIds: z.array(z.string()),
	}),
});

export type SimilarArticle = {
	id: string;
	similarityScore: number;
	headline: string;
	standfirst?: string;
	byline?: string;
	articleType: 'article' | 'liveblog';
	sectionId: string;
	pillarId?: string;
	wordCount: number;
	webPublicationDate: string;
	firstPublicationDate: string;
	toneTagIds: string[];
	keywordTagIds: string[];
};

export const parseSimilarArticleHits = (
	response: AOSSApi.Search_ResponseBody,
): SimilarArticle[] =>
	response.hits.hits.map((hit) => {
		const { _id, _score, _source } = similarArticleHit.parse(hit);
		return {
			id: _id,
			similarityScore: _score,
			headline: _source.headline.value,
			standfirst: _source.standfirst?.value,
			byline: _source.byline,
			articleType: _source.articleType,
			sectionId: _source.sectionId,
			pillarId: _source.pillarId,
			wordCount: _source.wordCount,
			webPublicationDate: _source.webPublicationDate,
			firstPublicationDate: _source.firstPublicationDate,
			toneTagIds: _source.toneTagIds,
			keywordTagIds: _source.keywordTagIds,
		};
	});
