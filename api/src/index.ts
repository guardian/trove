import { join } from 'node:path';
import { createClient } from 'datastore/client';
import serverless from 'serverless-http';
import { getFromEnvOrThrow } from 'shared/getFromEnvOrThrow';
import { createExpressApp } from './app.ts';
import { getLogger } from './logger.ts';

function createHandler(): serverless.Handler {
	const endpoint = getFromEnvOrThrow('OPENSEARCH_ENDPOINT');

	const openSearchClient = createClient(endpoint, {
		requestTimeout: 60_000,
		maxRetries: 1,
	});

	// Bundled as CJS, with demo/ packaged next to index.js
	return serverless(
		createExpressApp(openSearchClient, join(__dirname, 'demo')),
	);
}

// Errors thrown here happen before Express exists, so its error handler can't log them
function createHandlerOrThrow(): serverless.Handler {
	try {
		return createHandler();
	} catch (error) {
		getLogger().error({ message: 'Failed to initialise trove-api', error });
		throw error;
	}
}

export const handler = createHandlerOrThrow();
