import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { awsClientConfig } from 'shared/aws';

const isServerless = (endpoint: string) =>
	new URL(endpoint).hostname.endsWith('.aoss.amazonaws.com');

/** Signs requests for OpenSearch Serverless endpoints; docker-compose OpenSearch needs no auth. */
export const createClient = (endpoint: string): Client => {
	if (!isServerless(endpoint)) {
		return new Client({ node: endpoint });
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
