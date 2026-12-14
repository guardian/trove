import {
	BedrockRuntimeClient,
	InvokeModelCommand,
	ValidationException,
} from '@aws-sdk/client-bedrock-runtime';
import { z } from 'zod';
import { bedrockClientConfig } from './aws.ts';

export const MARENGO_3_0_MODEL_ID = 'twelvelabs.marengo-embed-3-0-v1:0';

// Marengo can only be invoked on demand in eu-west-1 through the EU inference profile
const inferenceProfileId = `eu.${MARENGO_3_0_MODEL_ID}`;

const bedrock = new BedrockRuntimeClient(bedrockClientConfig);

// Text input returns a single embedding, wrapped in a list
const MarengoTextResponse = z.object({
	data: z.tuple([z.object({ embedding: z.array(z.number()) })]),
});

/** Whether Bedrock rejected the text for exceeding Marengo's input length limit. */
export function isInputTooLong(error: unknown): boolean {
	// Bedrock reports this in two formats depending on where the limit is enforced
	return (
		error instanceof ValidationException &&
		/Text token count \d+ exceeds limit \d+|Text is too long\. Limit: \d+, Input Token count: \d+/.test(
			error.message,
		)
	);
}

export async function embedText(text: string): Promise<number[]> {
	const start = Date.now();
	const response = await bedrock.send(
		new InvokeModelCommand({
			modelId: inferenceProfileId,
			contentType: 'application/json',
			accept: 'application/json',
			body: JSON.stringify({ inputType: 'text', text: { inputText: text } }),
		}),
	);
	console.log(
		"Embedding text with Marengo 3.0, took %dms, response status %d, text preview '%s'",
		Date.now() - start,
		response.$metadata.httpStatusCode,
		text.slice(0, 70),
	);
	const json: unknown = JSON.parse(new TextDecoder().decode(response.body));
	return MarengoTextResponse.parse(json).data[0].embedding;
}
