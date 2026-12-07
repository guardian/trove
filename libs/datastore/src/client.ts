import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { awsClientConfig } from 'shared/aws';

/** Signs requests for OpenSearch Serverless when given its endpoint, otherwise targets docker-compose. */
export const createClient = (endpoint: string | undefined): Client => {
	if (!endpoint) {
		return new Client({ node: 'http://localhost:9200' });
	}

	return new Client({
		...AwsSigv4Signer({
			region: awsClientConfig.region,
			service: 'aoss',
			getCredentials: awsClientConfig.credentials,
		}),
		node: endpoint,
	});
};
