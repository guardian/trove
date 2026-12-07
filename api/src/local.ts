import { createClient } from 'datastore/client';
import { createExpressApp } from './app.ts';

const PORT = 3000;
const openSearchClient = createClient(undefined);

createExpressApp(openSearchClient).listen(PORT, () => {
	console.log(`Local dev API listening on port ${PORT}`);
});
