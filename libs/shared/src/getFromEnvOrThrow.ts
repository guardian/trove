export function getFromEnvOrThrow(key: string): string {
	const maybeVal = process.env[key];
	if (maybeVal && maybeVal.trim().length > 0) {
		return maybeVal;
	}
	throw Error(`Couldn't find expected environment variable: ${key}`);
}
