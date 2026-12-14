import { createClient } from 'datastore/client';
import { createExpressApp } from './app.ts';

const PORT = 3000;

// Set OPENSEARCH_ENDPOINT to query a deployed collection (e.g. PROD) instead of docker-compose
const openSearchClient = createClient(
	process.env.OPENSEARCH_ENDPOINT ?? 'http://localhost:9200',
);

createExpressApp(openSearchClient).listen(PORT, () => {
	console.log(`Local dev API listening on port ${PORT}`);
});
