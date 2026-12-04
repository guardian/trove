import { ValidationException } from '@aws-sdk/client-bedrock-runtime';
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
	// Only omit a preview Bedrock rejects, e.g. for being too long. Other errors, such as throttling, fail the
	// message so it's retried: a write can't add the preview later, as it would have the same internalRevision.
	const embeddedBodyTextPreview = (value: string | undefined) =>
		embeddedIfPresent(value)?.catch((error: unknown) => {
			if (!(error instanceof ValidationException)) {
				throw error;
			}
			console.error('Bedrock rejected the body text preview; omitting it', {
				embeddingEventId,
				source,
				articleId,
				error,
			});
			return undefined;
		});

	const [
		headlineEmbedded,
		standfirstEmbedded,
		combinedEmbedded,
		bodyTextPreviewEmbedded,
	] = (
		await Promise.allSettled([
			embedded(headline),
			embeddedIfPresent(standfirst),
			embedded(headlineAndStandfirst),
			embeddedBodyTextPreview(bodyTextPreview),
		])
	).map((result) => {
		if (result.status === 'rejected') {
			throw result.reason as unknown;
		}
		return result.value;
	});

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

/** Processes records concurrently, reporting failed ones so only they are retried. */
export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
	console.log(`Received ${event.Records.length} messages`);
	for (const record of event.Records) {
		console.log(
			`Message ${record.messageId} from ${record.eventSourceARN}: ${record.body}`,
		);
	}

	const results = await Promise.allSettled(event.Records.map(processRecord));

	const batchItemFailures = event.Records.flatMap((record, i) => {
		const result = results[i];
		if (result?.status !== 'rejected') {
			return [];
		}
		console.error('Failed to process message', {
			messageId: record.messageId,
			error: result.reason as unknown,
		});
		return [{ itemIdentifier: record.messageId }];
	});

	return { batchItemFailures };
};
