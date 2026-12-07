import { createClient } from 'datastore/client';
import serverless from 'serverless-http';
import { createExpressApp } from './app.ts';

function getFromEnvOrThrow(key: string): string {
	const maybeVal = process.env[key];
	if (maybeVal && maybeVal.trim().length > 0) {
		return maybeVal;
	}
	throw Error(`Couldn't find expected environment variable: ${key}`);
}

const endpoint = getFromEnvOrThrow('OPENSEARCH_ENDPOINT');

// Fail well within the Lambda's 25s timeout so errors go through the app's error handler
const openSearchClient = createClient(endpoint, {
	requestTimeout: 5_000,
	maxRetries: 1,
});

// serverless-http rather than @codegenie/serverless-express,
// which breaks request body parsing after async middleware.
// See https://github.com/CodeGenieApp/serverless-express/issues/693
export const handler = serverless(createExpressApp(openSearchClient));
