import { parseArgs } from 'node:util';

/** The stages deployed to AWS. */
export const awsStages = ['CODE', 'PROD'] as const;
export type AwsStage = (typeof awsStages)[number];

/** LOCAL is the local docker-compose environment. */
export const stages = ['LOCAL', ...awsStages] as const;
export type Stage = (typeof stages)[number];

/**
 * Parses a script's arguments, requiring `--stage` to be one of `allowed`.
 * Application code never needs the stage: scripts use it to find the resources to pass in.
 */
export function parseScriptArgs<S extends Stage>(
	allowed: readonly S[],
	args: string[] = process.argv.slice(2),
): { stage: S; positionals: string[] } {
	const { values, positionals } = parseArgs({
		args,
		options: { stage: { type: 'string' } },
		allowPositionals: true,
	});
	const stage = allowed.find((s) => s === values.stage);
	if (!stage) {
		throw new Error(`--stage must be one of ${allowed.join(', ')}`);
	}
	return { stage, positionals };
}
