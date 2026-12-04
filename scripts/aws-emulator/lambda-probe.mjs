// Deployed by lambda-probe.sh. Reports what the emulated Lambda runtime can do.
import dns from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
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

const httpsGet = (url) =>
	new Promise((resolve, reject) => {
		https.get(url, (res) => resolve(res.statusCode)).on('error', reject);
	});

const tcpConnect = (host, port) =>
	new Promise((resolve, reject) => {
		const socket = net.connect({ host, port }, () => {
			resolve('connected');
			socket.destroy();
		});
		socket.on('error', reject);
	});

// A public IP (Cloudflare DNS), to rule out DNS as the only problem.
const PUBLIC_IP = '1.1.1.1';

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
	dns: {
		awsHostname: await attempt(() => dns.lookup('sqs.eu-west-1.amazonaws.com')),
		exampleCom: await attempt(() => dns.lookup('example.com')),
		capi: await attempt(() => dns.lookup('content.guardianapis.com')),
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
		publicIpFetch: await attempt(() => request(`https://${PUBLIC_IP}/`)),
		publicIpHttpsModule: await attempt(() => httpsGet(`https://${PUBLIC_IP}/`)),
		publicIpRawTcp: await attempt(() => tcpConnect(PUBLIC_IP, 443)),
		hostPort9200: await attempt(() => request('http://localhost:9200/')),
		emulatorPort9297: await attempt(() => request('https://127.0.0.1:9297/')),
		bedrockRuntime: await attempt(() =>
			request('https://bedrock-runtime.eu-west-1.amazonaws.com/model/x/invoke'),
		),
	},
});
