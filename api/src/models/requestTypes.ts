import { z } from 'zod';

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
		.array(SearchField)
		.min(1)
		.max(1)
		.default((): SearchField[] => ['headlineAndStandfirst']),
});
export type SimilarArticlesRequest = z.infer<typeof SimilarArticlesRequest>;
