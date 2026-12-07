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

function createHandler(): serverless.Handler {
	const endpoint = getFromEnvOrThrow('OPENSEARCH_ENDPOINT');

	const openSearchClient = createClient(endpoint, {
		requestTimeout: 5_000,
		maxRetries: 1,
	});

	return serverless(createExpressApp(openSearchClient));
}

// Errors thrown here happen before Express exists, so its error handler can't log them
function createHandlerOrThrow(): serverless.Handler {
	try {
		return createHandler();
	} catch (error) {
		console.error('Failed to initialise trove-api', { error });
		throw error;
	}
}

export const handler = createHandlerOrThrow();
