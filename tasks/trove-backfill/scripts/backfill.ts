/**
 * Runs the backfill from your machine against a stage, finding its resources in SSM
 * as CDK would set them on the container. Needs Janus credentials for the `capi`
 * profile (the npm script sets AWS_PROFILE=capi).
 *
 *   npm run backfill -w trove-backfill -- --stage CODE
 */
import { createInterface } from 'node:readline/promises';
import { parameterNames } from 'shared/parameters';
import { getSsmParameter } from 'shared/ssm';
import { awsStages, parseScriptArgs } from 'shared/stage';

const { stage } = parseScriptArgs(awsStages);

if (stage === 'PROD') {
	const readline = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	const answer = await readline.question(
		'This sends real embedding events to PROD. Type PROD to continue: ',
	);
	readline.close();
	if (answer !== 'PROD') {
		console.log('Aborted');
		process.exit(1);
	}
}

const parameters = parameterNames(stage);
process.env.CAPI_KEY_PARAMETER = parameters.capiKey;
process.env.BACKFILL_EMBEDDER_QUEUE_URL = await getSsmParameter(
	parameters.backfillQueueUrl,
);

// Imported after setting the env, as it reads it on load
await import('../src/index.ts');
