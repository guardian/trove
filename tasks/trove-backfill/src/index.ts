import { backfillQuery, fetchBackfillPage } from 'shared/capi';
import { logRuntimeVersions } from 'shared/runtimeVersions';
import { sendEmbeddingEvents } from 'shared/sqs';
import { getSsmParameter } from 'shared/ssm';
import { runBackfill } from './backfill.ts';
import { parseBackfillInput } from './input.ts';

logRuntimeVersions();

const capiKeyParameter = process.env.CAPI_KEY_PARAMETER;
if (!capiKeyParameter) {
	throw new Error('CAPI_KEY_PARAMETER is not set');
}
const queueUrl = process.env.BACKFILL_EMBEDDER_QUEUE_URL;
if (!queueUrl) {
	throw new Error('BACKFILL_EMBEDDER_QUEUE_URL is not set');
}
const input = parseBackfillInput(process.env.BACKFILL_INPUT);

const main = async () => {
	console.log(`Starting backfill with input ${JSON.stringify(input)}`);
	// Built once, as the query must stay the same for the whole run
	const query = backfillQuery(input);
	console.log('Fetching the CAPI key from SSM');
	const key = await getSsmParameter(capiKeyParameter);
	console.log('Fetched the CAPI key from SSM');
	await runBackfill(
		(cursor) => fetchBackfillPage(key, query, cursor),
		(events) => sendEmbeddingEvents(queueUrl, events),
		input.cursor,
	);
};

main().catch((error: unknown) => {
	console.error(error);
	process.exit(1);
});
