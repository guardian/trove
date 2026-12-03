/** SSM parameters shared between the CDK stacks and the scripts that target a stage. */
export const parameterNames = (stage: string) => ({
	capiKey: `/${stage}/content-api-trove/trove/capi-key`,
	backfillQueueUrl: `/${stage}/content-api-trove/trove/backfill-queue-url`,
	// The OpenSearch endpoint has a random id, so the Trove stack and scripts find it here
	openSearchEndpoint: `/${stage}/content-api/trove/opensearch/endpoint`,
	openSearchCollectionArn: `/${stage}/content-api/trove/opensearch/collection-arn`,
});
