import { Client, type ClientOptions } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { awsClientConfig } from 'shared/aws';

// docker-compose OpenSearch, which needs no auth
const localHosts = [
	// From this machine: datastore scripts with --stage LOCAL, seed-local, invoke-local and tests
	'localhost',
	// From the Docker network: the embedder in MiniStack, via the SSM parameter set by deploy.sh
	'opensearch',
];

export type AOSSClient = Pick<Client, 'get' | 'search'>;

/** Signs requests for OpenSearch Serverless, and throws for any endpoint that's neither Serverless nor local. */
export const createClient = (
	endpoint: string,
	options: ClientOptions = {},
): Client => {
	const { hostname } = new URL(endpoint);

	if (localHosts.includes(hostname)) {
		return new Client({ ...options, node: endpoint });
	}

	// OpenSearch Serverless on CODE and PROD, from the collection's endpoint in SSM
	if (hostname.endsWith('.aoss.eu-west-1.on.aws')) {
		return new Client({
			...options,
			...AwsSigv4Signer({
				region: awsClientConfig.region,
				service: 'aoss',
				getCredentials: awsClientConfig.credentials,
			}),
			node: endpoint,
		});
	}

	throw new Error(
		`Unexpected OpenSearch endpoint ${endpoint}: expected OpenSearch Serverless or docker-compose`,
	);
};
