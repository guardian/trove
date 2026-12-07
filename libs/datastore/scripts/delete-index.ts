/**
 * Deletes an index after asking for confirmation.
 * On AWS, only indices no longer declared in `articleIndices` can be deleted, e.g. the old version after a migration.
 * Locally, declared indices can be deleted too, e.g. to recreate one after changing its mapping.
 *
 *   npm run delete-index -w datastore -- --stage LOCAL articles-v1   # docker-compose
 *   npm run delete-index -w datastore -- --stage CODE articles-v1    # Serverless, with capi Janus credentials
 */
import { createInterface } from 'node:readline/promises';
import { parseScriptArgs, stages } from 'shared/stage';
import { createClient } from '../src/client.ts';
import { openSearchEndpoint } from '../src/endpoint.ts';
import { articleIndices } from '../src/indices.ts';

const {
	stage,
	positionals: [index],
} = parseScriptArgs(stages);
if (!index) {
	throw new Error(
		'Usage: npm run delete-index -w datastore -- --stage <stage> <index>',
	);
}
// On CODE and PROD, we don't want to delete an index that's still referenced in our logic
if (
	stage !== 'LOCAL' &&
	Object.values(articleIndices).some(({ name }) => name === index)
) {
	throw new Error(
		`"${index}" is still declared in articleIndices, remove it first`,
	);
}

const endpoint = await openSearchEndpoint(stage);
const client = createClient(endpoint);
const { body } = await client.count({ index });

console.log(`
!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
  WARNING: this permanently deletes an index and all its documents
!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

  Stage:     ${stage}
  Endpoint:  ${endpoint ?? 'http://localhost:9200'}
  Index:     ${index}
  Documents: ${body.count}
`);

const readline = createInterface({
	input: process.stdin,
	output: process.stdout,
});
const answer = await readline.question(
	`Type the index name to confirm deletion: `,
);
readline.close();

if (answer !== index) {
	console.log('Aborted, nothing was deleted');
	process.exit(1);
}

await client.indices.delete({ index });
console.log(`Deleted "${index}"`);
