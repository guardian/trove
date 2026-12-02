import { z } from 'zod';

const isoDate = z.iso
	.date()
	.describe('A date in YYYY-MM-DD format, inclusive of the whole day');

/**
 * The input to a backfill run, from the Step Function execution input. Every field is optional, so `{}` backfills
 * everything, newest first. Unknown keys (e.g. the console's default `Comment`) are ignored.
 */
const BackfillInput = z
	.object({
		newestLastModified: isoDate.optional(),
		oldestLastModified: isoDate.optional(),
		/** The CAPI ID to start after. Only valid with the same dates as the run it came from. */
		cursor: z.string().min(1).optional(),
	})
	.refine(
		({ newestLastModified, oldestLastModified }) =>
			!newestLastModified ||
			!oldestLastModified ||
			oldestLastModified <= newestLastModified,
		{ message: 'oldestLastModified must not be after newestLastModified' },
	);

export type BackfillInput = z.infer<typeof BackfillInput>;

/** Parses the JSON backfill input, throwing if it's invalid. An unset or empty input means a full backfill. */
export function parseBackfillInput(raw: string | undefined): BackfillInput {
	if (!raw?.trim()) {
		return {};
	}
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		throw new Error(`Backfill input is not valid JSON: ${raw}`);
	}
	const result = BackfillInput.safeParse(json);
	if (!result.success) {
		throw new Error(`Invalid backfill input: ${z.prettifyError(result.error)}`);
	}
	return result.data;
}
