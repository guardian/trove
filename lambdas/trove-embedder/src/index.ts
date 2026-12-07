import type { SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { ArticleV1 } from 'datastore/article';
import { EmbeddingEvent } from 'shared/embeddingEvent';
import { embedText } from './marengo.ts';
import { deleteArticle, writeArticle } from './opensearch.ts';

const embedded = async (value: string) => ({
	value,
	embeddings: { marengo_3_0: await embedText(value) },
});

async function processRecord(record: SQSRecord): Promise<void> {
	const event = EmbeddingEvent.parse(JSON.parse(record.body));
	const { embeddingEventId, source } = event;
	const { articleId } = event.payload;

	if (event.eventType === 'delete') {
		await deleteArticle(articleId);
		console.log('Deleted article', {
			embeddingEventId,
			source,
			articleId,
		});
		return;
	}

	const payload = event.payload;
	const { headline, standfirst, bodyTextPreview } = payload;
	const headlineAndStandfirst = [headline, standfirst]
		.filter((value): value is string => value !== undefined)
		.join('\n');

	const embeddedIfPresent = (value: string | undefined) =>
		value === undefined ? undefined : embedded(value);
	const embeddedBodyTextPreview = (value: string | undefined) =>
		embeddedIfPresent(value)?.catch((error: unknown) => {
			console.error('Failed to embed body text preview; omitting it', {
				embeddingEventId,
				source,
				articleId,
				error,
			});
			return undefined;
		});

	// One Bedrock request at a time, so Bedrock concurrency is bounded by Lambda concurrency
	const headlineEmbedded = await embedded(headline);
	const standfirstEmbedded = await embeddedIfPresent(standfirst);
	const combinedEmbedded = await embedded(headlineAndStandfirst);
	const bodyTextPreviewEmbedded =
		await embeddedBodyTextPreview(bodyTextPreview);

	const document: ArticleV1 = ArticleV1.parse({
		headline: headlineEmbedded,
		standfirst: standfirstEmbedded,
		byline: payload.byline,
		articleType: payload.articleType,
		sectionId: payload.sectionId,
		pillarId: payload.pillarId,
		headlineAndStandfirst: combinedEmbedded,
		bodyTextPreview: bodyTextPreviewEmbedded,
		toneTagIds: payload.toneTagIds,
		keywordTagIds: payload.keywordTagIds,
		internalRevision: payload.internalRevision,
		wordCount: payload.wordCount,
		storedAt: new Date().toISOString(),
		webPublicationDate: payload.webPublicationDate,
		firstPublicationDate: payload.firstPublicationDate,
	});

	await writeArticle(articleId, document);
	console.log('Stored article', {
		embeddingEventId,
		source,
		articleId,
		internalRevision: document.internalRevision,
	});
}

/**
 * Processes records one at a time, so an invocation never has more than one Bedrock request in flight.
 * Failed records are reported so only they are retried.
 */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
	console.log(`Received ${event.Records.length} messages`);
	for (const record of event.Records) {
		console.log(
			`Message ${record.messageId} from ${record.eventSourceARN}: ${record.body}`,
		);
	}

	const batchItemFailures: SQSBatchResponse['batchItemFailures'] = [];
	for (const record of event.Records) {
		try {
			await processRecord(record);
		} catch (error) {
			console.error('Failed to process message', {
				messageId: record.messageId,
				error,
			});
			batchItemFailures.push({ itemIdentifier: record.messageId });
		}
	}

	return { batchItemFailures };
};
