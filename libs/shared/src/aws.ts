import { fromIni } from '@aws-sdk/credential-provider-ini';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';

const region = process.env.AWS_REGION ?? 'eu-west-1';

const assumeRoleArn = process.env.TROVE_ASSUME_ROLE_ARN;

/**
 * Uses the default credential chain: the execution role on AWS, and on a laptop the
 * profile in AWS_PROFILE, which npm scripts that call AWS set to `capi`.
 *
 * With TROVE_ASSUME_ROLE_ARN, those credentials only assume that role, e.g. the demo's read-only role. The SDK
 * assumes it again when the session (an hour at most, as it's role chaining) expires.
 */
export const awsClientConfig = {
	region,
	credentials: assumeRoleArn
		? fromTemporaryCredentials({
				params: { RoleArn: assumeRoleArn, RoleSessionName: 'trove-local' },
				masterCredentials: defaultProvider(),
				clientConfig: { region },
			})
		: defaultProvider(),
};

const bedrockProfile = process.env.BEDROCK_AWS_PROFILE;

/**
 * In the local MiniStack environment, every client is sent to MiniStack by AWS_ENDPOINT_URL. Bedrock can't be
 * emulated, so when BEDROCK_AWS_PROFILE is set, the Bedrock client ignores that endpoint and calls real AWS with the
 * profile's credentials. fromIni reads only the profile, ignoring MiniStack's credentials in the environment.
 */
export const bedrockClientConfig = bedrockProfile
	? {
			region,
			credentials: fromIni({ profile: bedrockProfile }),
			ignoreConfiguredEndpointUrls: true,
		}
	: awsClientConfig;
