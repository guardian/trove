import type { SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { ArticleV1 } from 'datastore/article';
import { EmbeddingEvent } from 'shared/embeddingEvent';
import { embedText, isInputTooLong } from './marengo.ts';
import { deleteArticle, writeArticle } from './opensearch.ts';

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

	/**
	 * Embeds a field, logging which one failed. Optional fields that are too long for Marengo
	 * are omitted; any other failure is rethrown so the message is retried.
	 */
	const embedField = async (
		field: keyof ArticleV1,
		value: string | undefined,
		{ optional }: { optional: boolean },
	) => {
		if (value === undefined) {
			return undefined;
		}
		try {
			return {
				value,
				embeddings: { marengo_3_0: await embedText(value) },
			};
		} catch (error) {
			const context = { field, embeddingEventId, source, articleId, error };
			if (optional && isInputTooLong(error)) {
				console.error(`Input too long to embed ${field}; omitting it`, context);
				return undefined;
			}
			console.error(`Failed to embed ${field}`, context);
			throw error;
		}
	};

	const [
		headlineEmbedded,
		standfirstEmbedded,
		combinedEmbedded,
		bodyTextPreviewEmbedded,
	] = (
		await Promise.allSettled([
			embedField('headline', headline, { optional: false }),
			embedField('standfirst', standfirst, { optional: true }),
			embedField('headlineAndStandfirst', headlineAndStandfirst, {
				optional: true,
			}),
			embedField('bodyTextPreview', bodyTextPreview, { optional: true }),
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
