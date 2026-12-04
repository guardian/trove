import { Client, type ClientOptions } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { awsClientConfig } from 'shared/aws';

/** Signs requests for OpenSearch Serverless when OPENSEARCH_ENDPOINT is set, otherwise targets docker-compose. */
export const createClient = (
	options: Pick<ClientOptions, 'requestTimeout' | 'maxRetries'> = {},
): Client => {
	const endpoint = process.env.OPENSEARCH_ENDPOINT;
	if (!endpoint) {
		return new Client({ ...options, node: 'http://localhost:9200' });
	}

	return new Client({
		...options,
		...AwsSigv4Signer({
			region: awsClientConfig.region,
			service: 'aoss',
			getCredentials: awsClientConfig.credentials,
		}),
		node: endpoint,
	});
};
