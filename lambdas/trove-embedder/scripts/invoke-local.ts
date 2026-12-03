/**
 * Runs the embedder handler locally against real Bedrock, with each message in a
 * JSON file sent as one SQS record. Needs Janus credentials for the `capi` profile
 * (the npm script sets AWS_PROFILE=capi).
 * Documents are written to OpenSearch for the stage: docker-compose for LOCAL, or
 * the Serverless collection for CODE.
 *
 *   npm run invoke-local -w trove-embedder -- --stage LOCAL                       # scripts/events/sample.json
 *   npm run invoke-local -w trove-embedder -- --stage CODE path/to/events.json
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { openSearchEndpoint } from 'datastore/endpoint';
import { parseScriptArgs } from 'shared/stage';

const {
	stage,
	positionals: [path],
} = parseScriptArgs(['LOCAL', 'CODE']);

// The handler reads its resources from the env, like on AWS where CDK sets them
const endpoint = await openSearchEndpoint(stage);
if (endpoint) {
	process.env.OPENSEARCH_ENDPOINT = endpoint;
}
// Imported after setting the env, as the handler creates its OpenSearch client on load
const { handler } = await import('../src/index.ts');

const file = resolve(
	path ?? new URL('events/sample.json', import.meta.url).pathname,
);
const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
const messages = Array.isArray(parsed) ? parsed : [parsed];

const event: SQSEvent = {
	Records: messages.map(
		(message, i) =>
			({
				messageId: `local-${i}`,
				body: JSON.stringify(message),
			}) as SQSRecord,
	),
};

console.log(
	`Invoking handler with ${event.Records.length} message(s) from ${file}`,
);
const response = await handler(event);
console.log('Response:', JSON.stringify(response, null, 2));
