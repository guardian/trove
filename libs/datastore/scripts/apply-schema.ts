/**
 * Creates the article indices if missing. Safe to re-run.
 *
 *   npm run apply-schema -w datastore -- --stage LOCAL   # docker-compose
 *   npm run apply-schema -w datastore -- --stage CODE    # Serverless, with capi Janus credentials
 */
import { parseScriptArgs, stages } from 'shared/stage';
import { applySchema } from '../src/apply-schema.ts';
import { createClient } from '../src/client.ts';
import { openSearchEndpoint } from '../src/endpoint.ts';

const { stage } = parseScriptArgs(stages);
await applySchema(createClient(await openSearchEndpoint(stage)));
