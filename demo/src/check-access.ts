/**
 * Checks the demo's read-only access: what it needs works, and writes are refused.
 * Run with `npm run check-access -w demo`, with the demo's Janus credentials in the `capi` profile.
 */
import {
	BedrockRuntimeClient,
	InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { createClient } from 'datastore/client';
import { awsClientConfig } from 'shared/aws';
import { getSsmParameter } from 'shared/ssm';
import { config, resolveEndpoint } from './config.ts';

const results: boolean[] = [];

async function check(
	name: string,
	expect: 'allowed' | 'refused',
	fn: () => Promise<unknown>,
) {
	let outcome: string;
	let result: 'allowed' | 'refused' | 'error';
	try {
		const value = await fn();
		result = 'allowed';
		outcome = String(JSON.stringify(value)).slice(0, 80);
	} catch (error) {
		const {
			statusCode,
			name: errorName,
			message,
		} = error as Error & {
			statusCode?: number;
		};
		// A 404 got past the permission checks. Anything but a permission error (e.g. a network error) proves nothing.
		result =
			statusCode === 404
				? 'allowed'
				: statusCode === 403 || errorName === 'AccessDeniedException'
					? 'refused'
					: 'error';
		outcome = `${statusCode ?? errorName}: ${message.slice(0, 100)}`;
	}
	const pass = result === expect;
	results.push(pass);
	console.log(
		`${pass ? '✅' : '❌'} ${expect.padEnd(7)} ${name.padEnd(34)} ${outcome}`,
	);
}

const endpoint = await resolveEndpoint();
console.log(`Endpoint: ${endpoint}, index: ${config.index}\n`);
const os = createClient(endpoint);
const bedrock = new BedrockRuntimeClient(awsClientConfig);

await check('SSM: CAPI key', 'allowed', async () => {
	await getSsmParameter(config.capiKeyParameter);
	return 'read';
});
await check('Bedrock: embed with Marengo', 'allowed', async () => {
	const response = await bedrock.send(
		new InvokeModelCommand({
			modelId: `eu.${config.model.modelId}`,
			contentType: 'application/json',
			body: JSON.stringify({ inputType: 'text', text: { inputText: 'hello' } }),
		}),
	);
	return `${response.body.length} bytes`;
});
await check(
	'OpenSearch: _count',
	'allowed',
	async () => (await os.count({ index: config.index })).body.count,
);
await check(
	'OpenSearch: _search',
	'allowed',
	async () =>
		(
			await os.search({
				index: config.index,
				body: { size: 1, _source: ['headline'] },
			})
		).body.hits.hits[0]?._source as unknown,
);
await check('OpenSearch: _mapping', 'allowed', async () => {
	await os.indices.getMapping({ index: config.index });
	return 'read';
});

// Needs only aoss:DescribeIndex, and lists only the indices the role can describe
await check('OpenSearch: _cat/indices', 'allowed', async () =>
	(await os.cat.indices({ format: 'json' })).body.map((i) => i.index),
);

// Harmless if wrongly allowed: the document doesn't exist (so would 404), and the mapping update adds nothing.
// DeleteIndex can't be checked safely: deleting a missing index 404s before the permission check.
await check('OpenSearch: delete document', 'refused', () =>
	os.delete({ index: config.index, id: 'check-access-does-not-exist' }),
);
await check('OpenSearch: update mapping', 'refused', () =>
	os.indices.putMapping({ index: config.index, body: { properties: {} } }),
);
await check('SSM: another parameter', 'refused', () =>
	getSsmParameter('/PROD/content-api-trove/trove/capi-key'),
);

process.exitCode = results.every(Boolean) ? 0 : 1;
