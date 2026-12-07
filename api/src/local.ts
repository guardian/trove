import { createClient } from 'datastore/client';
import { getFromEnvOrThrow } from 'shared/getFromEnvOrThrow';
import { createExpressApp } from './app.ts';

const PORT = 3000;

const endpoint = getFromEnvOrThrow('OPENSEARCH_ENDPOINT');

const openSearchClient = createClient(endpoint);

createExpressApp(openSearchClient).listen(PORT, () => {
	console.log(`Local dev API listening on port ${PORT}`);
});
