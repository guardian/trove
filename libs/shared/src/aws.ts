import { fromIni } from '@aws-sdk/credential-provider-ini';
import { defaultProvider } from '@aws-sdk/credential-provider-node';

const region = process.env.AWS_REGION ?? 'eu-west-1';

/**
 * Uses the default credential chain: the execution role on AWS, and on a laptop the
 * profile in AWS_PROFILE, which npm scripts that call AWS set to `capi`.
 */
export const awsClientConfig = {
	region,
	credentials: defaultProvider(),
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
