import { defaultProvider } from '@aws-sdk/credential-provider-node';

/**
 * Uses the default credential chain: the execution role on AWS, and on a laptop the
 * profile in AWS_PROFILE, which npm scripts that call AWS set to `capi`.
 */
export const awsClientConfig = {
	region: process.env.AWS_REGION ?? 'eu-west-1',
	credentials: defaultProvider(),
};
