import { createClient } from 'datastore/client';
import { createExpressApp } from './app.ts';

const PORT = 3000;

const openSearchClient = createClient('http://localhost:9200');

createExpressApp(openSearchClient).listen(PORT, () => {
	// eslint-disable-next-line no-restricted-syntax -- plain text is easier to read when running locally
	console.log(`Local dev API listening on port ${PORT}`);
});
