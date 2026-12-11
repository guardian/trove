import { join } from 'node:path';
import { createClient } from 'datastore/client';
import { createExpressApp } from './app.ts';

const PORT = 3000;

const openSearchClient = createClient('http://localhost:9200');

createExpressApp(openSearchClient, join(import.meta.dirname, 'demo')).listen(
	PORT,
	() => {
		// eslint-disable-next-line no-restricted-syntax -- plain text is easier to read when running locally so we don't want to use the structured logging helper
		console.log(`Local dev API listening on port ${PORT}`);
	},
);
