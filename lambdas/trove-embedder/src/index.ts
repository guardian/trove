import type { SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import { ArticleV1 } from 'datastore/article';
import { EmbeddingEvent } from 'shared/embeddingEvent';
import { embedText, isInputTooLong } from 'shared/marengo';
import { logRuntimeVersions } from 'shared/runtimeVersions';
import { deleteArticle, writeArticle } from './opensearch.ts';

// Module scope, so this runs once per cold start
logRuntimeVersions();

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
			console.log(`About to embed ${field}...`);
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

	// One Bedrock request at a time, so Bedrock concurrency is bounded by Lambda concurrency
	const headlineEmbedded = await embedField('headline', headline, {
		optional: false,
	});
	const standfirstEmbedded = await embedField('standfirst', standfirst, {
		optional: true,
	});
	const combinedEmbedded = await embedField(
		'headlineAndStandfirst',
		headlineAndStandfirst,
		{ optional: true },
	);
	const bodyTextPreviewEmbedded = await embedField(
		'bodyTextPreview',
		bodyTextPreview,
		{ optional: true },
	);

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
