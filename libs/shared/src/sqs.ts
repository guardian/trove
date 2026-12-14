import { SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs';
import { awsClientConfig } from './aws.ts';
import type { EmbeddingEvent } from './embeddingEvent.ts';

const sqs = new SQSClient(awsClientConfig);

// The maximum number of messages in a single SendMessageBatch request
const maxBatchSize = 10;

// SQS rejects characters outside the XML character set. JSON.stringify already escapes control characters and lone
// surrogates, leaving only the U+FFFE and U+FFFF noncharacters, which occasionally appear in CAPI body text.
const sqsInvalidChars = /[\uFFFE\uFFFF]/g;

const checkAndIgnoreInvalidChars = (message: string): string => {
	const invalidChars = message.match(sqsInvalidChars);
	const cleanedMessage = message.replace(sqsInvalidChars, '');
	if (invalidChars) {
		console.warn(
			`Message contains ${invalidChars.length} invalid characters, which will be removed before sending to SQS`,
			cleanedMessage,
		);
	}
	return cleanedMessage;
};

/** Sends embedding events to the queue in batches, throwing if any message fails to send. */
export async function sendEmbeddingEvents(
	queueUrl: string,
	events: EmbeddingEvent[],
): Promise<void> {
	for (let i = 0; i < events.length; i += maxBatchSize) {
		const batch = events.slice(i, i + maxBatchSize);
		const { Failed = [] } = await sqs.send(
			new SendMessageBatchCommand({
				QueueUrl: queueUrl,
				Entries: batch.map((e) => ({
					Id: e.embeddingEventId,
					MessageBody: checkAndIgnoreInvalidChars(JSON.stringify(e)),
				})),
			}),
		);
		if (Failed.length > 0) {
			throw new Error(
				`Failed to send ${Failed.length} messages to SQS: ${JSON.stringify(Failed)}`,
			);
		}
	}
	console.log(`Sent ${events.length} messages to SQS`);
}
