import { join } from 'node:path';
import { createClient } from 'datastore/client';
import { createExpressApp } from './app.ts';
import { fileSnapshots } from './snapshots.ts';

const PORT = 3000;

const openSearchClient = createClient('http://localhost:9200');

createExpressApp(openSearchClient, {
	demoDir: join(import.meta.dirname, 'demo'),
	// Where `npm run snapshot:map -w demo` writes them. Not in Git
	getSnapshot: fileSnapshots(join(import.meta.dirname, '../snapshots')),
}).listen(PORT, () => {
	console.log(`Local dev API listening on port ${PORT}`);
});
