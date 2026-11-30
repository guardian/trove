// Deployed by lambda-probe.sh. Reports what the emulated Lambda runtime can do.
import { readFileSync } from 'node:fs';
import v8 from 'node:v8';

const attempt = async (fn) => {
	try {
		return { ok: await fn() };
	} catch (e) {
		const cause = e.cause ? ` (cause: ${e.cause.code ?? e.cause.message})` : '';
		return { error: `${e.name}: ${e.message}${cause}`.slice(0, 400) };
	}
};

const request = async (url) => {
	const res = await fetch(url, { method: 'POST' });
	return `${res.status} ${(await res.text()).slice(0, 300)}`;
};

export const handler = async () => ({
	runtime: {
		version: process.version,
		versions: process.versions,
		hasV8GetHeapStatistics: typeof v8.getHeapStatistics === 'function',
	},
	filesystem: {
		hostFile: await attempt(() => readFileSync('/etc/hostname', 'utf8')),
	},
	sdk: {
		clientSqs: await attempt(
			async () => typeof (await import('@aws-sdk/client-sqs')).SQSClient,
		),
		credentialProviderNode: await attempt(
			async () =>
				typeof (await import('@aws-sdk/credential-provider-node'))
					.defaultProvider,
		),
	},
	env: {
		AWS_ENDPOINT_URL: process.env.AWS_ENDPOINT_URL ?? null,
		AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID ?? null,
	},
	network: {
		awsHostname: await attempt(async () => {
			const { STSClient, GetCallerIdentityCommand } =
				// Provided by the Lambda runtime, not this repo.
				// eslint-disable-next-line import/no-unresolved -- see above
				await import('@aws-sdk/client-sts');
			return (await new STSClient({}).send(new GetCallerIdentityCommand({})))
				.Arn;
		}),
		publicInternet: await attempt(() =>
			request('https://content.guardianapis.com/'),
		),
		hostPort9200: await attempt(() => request('http://localhost:9200/')),
		emulatorPort9297: await attempt(() => request('https://127.0.0.1:9297/')),
		bedrockRuntime: await attempt(() =>
			request('https://bedrock-runtime.eu-west-1.amazonaws.com/model/x/invoke'),
		),
	},
});
