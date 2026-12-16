import { openSearchEndpoint } from 'datastore/endpoint';
import { articleIndices } from 'datastore/indices';
import { embeddingModels } from 'datastore/open-search-embeddings';
import { type Stage, stages } from 'shared/stage';

const stageEnv = process.env.TROVE_STAGE ?? 'LOCAL';
const stage = stages.find((s) => s === stageEnv);
if (!stage) {
	throw new Error(`TROVE_STAGE must be one of ${stages.join(', ')}`);
}

export const config = {
	stage: stage satisfies Stage,
	port: Number(process.env.PORT ?? 4000),
	index: process.env.TROVE_INDEX ?? articleIndices.v1.name,
	model: embeddingModels.marengo_3_0,
	modelKey: 'marengo_3_0' as const,
	/** The CAPI key for thumbnails: CAPI_KEY, or the shared local key in SSM (readable with the "run Trove locally" policy) */
	capiKeyParameter:
		process.env.CAPI_KEY_PARAMETER ?? '/LOCAL/content-api-trove/trove/capi-key',
	/** Rough Bedrock price for cost estimates. Marengo 3.0 text, USD per 1k input tokens */
	usdPer1kTokens: Number(process.env.MARENGO_USD_PER_1K_TOKENS ?? 0.00007),
};

export const resolveEndpoint = async (): Promise<string> =>
	process.env.OPENSEARCH_ENDPOINT ?? openSearchEndpoint(config.stage);

/** The embedded fields, in the order the UI shows them. */
export const embeddedFields = [
	'headline',
	'standfirst',
	'headlineAndStandfirst',
	'bodyTextPreview',
] as const;
export type EmbeddedField = (typeof embeddedFields)[number];

export const isEmbeddedField = (value: unknown): value is EmbeddedField =>
	embeddedFields.includes(value as EmbeddedField);

export const vectorPath = (field: EmbeddedField): string =>
	`${field}.embeddings.${config.modelKey}`;
