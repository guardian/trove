/**
 * Prints a base64 thrift-encoded Crier event for a CAPI article, as the listener receives from Kinesis.
 * An update is a retrievableContent event, so the listener fetches the article from CAPI.
 * Used by scripts/local/put-event.sh.
 *
 *   node scripts/encode-event.ts update world/2026/oct/30/example
 *   node scripts/encode-event.ts delete world/2026/oct/30/example
 */
import { EventSerde } from '@guardian/content-api-models/crier/event/v1/event.js';
import { EventType } from '@guardian/content-api-models/crier/event/v1/eventType.js';
import { crierEvent } from 'shared/testing/fixtures';
import { encodeThrift } from 'shared/testing/thrift';

const [kind, articleId] = process.argv.slice(2);
if ((kind !== 'update' && kind !== 'delete') || !articleId) {
	throw new Error('Usage: encode-event.ts <update|delete> <articleId>');
}

const event =
	kind === 'update'
		? crierEvent({
				payloadId: articleId,
				payload: {
					kind: 'retrievableContent',
					retrievableContent: {
						id: articleId,
						capiUrl: `https://content.guardianapis.com/${articleId}`,
					},
				},
			})
		: crierEvent({ payloadId: articleId, eventType: EventType.DELETE });

console.log(encodeThrift(event, EventSerde).toString('base64'));
