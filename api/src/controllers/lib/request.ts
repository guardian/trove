import { z } from 'zod';

export const NonEmptyString = z.string().trim().min(1);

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
	byline: NonEmptyString.optional(),
	sectionId: z.array(NonEmptyString).optional(),
	pillarId: z.array(NonEmptyString).optional(),
});
export type SearchFilters = z.infer<typeof SearchFilters>;

export const SearchField = z.enum([
	'headline',
	'standfirst',
	'headlineAndStandfirst',
	'bodyTextPreview',
]);
export type SearchField = z.infer<typeof SearchField>;

export const BaseSimilarArticlesRequest = z.strictObject({
	k: z.number().int().min(1).max(100).default(10),
	/**
	 * @todo we're starting off with just accepting one field, but at some point we will want to allow search across multiple
	 */
	searchFields: z
		.tuple([SearchField])
		.default((): [SearchField] => ['headlineAndStandfirst']),
	filters: SearchFilters.default({}),
});
export type BaseSimilarArticlesRequest = z.infer<
	typeof BaseSimilarArticlesRequest
>;
