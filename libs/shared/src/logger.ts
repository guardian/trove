interface LogLine {
	/**
	 * The message to log.
	 */
	message: string;
	/**
	 * Any additional markers to log.
	 */
	[key: string]: unknown;
}

export type LogFields = Record<string, unknown>;

export interface Logger {
	log: (line: LogLine) => void;
	debug: (line: LogLine) => void;
	warn: (line: LogLine) => void;
	error: (line: LogLine) => void;
}

// JSON.stringify serialises Error instances as {}, so copy out the useful properties
function replacer(_key: string, value: unknown): unknown {
	if (value instanceof Error) {
		return {
			name: value.name,
			message: value.message,
			stack: value.stack,
			...(value.cause !== undefined && { cause: value.cause }),
		};
	}
	if (typeof value === 'bigint') {
		return value.toString();
	}
	return value;
}

function format(defaultFields: LogFields, line: LogLine): string {
	const fields = { ...defaultFields, ...line };
	try {
		return JSON.stringify(fields, replacer);
	} catch (error) {
		// Logging must never throw, e.g. on circular references
		try {
			return JSON.stringify(
				{
					...defaultFields,
					message: line.message,
					logSerialisationError: String(error),
				},
				replacer,
			);
		} catch {
			return JSON.stringify({
				message: line.message,
				logSerialisationError: String(error),
			});
		}
	}
}

/**
 * Produces a log message with markers compatible with https://github.com/guardian/cloudwatch-logs-management.
 * Note: if using within AWS Lambda, the Lambda must also log in text format not JSON.
 *
 * @see https://github.com/guardian/cloudwatch-logs-management/issues/326
 */
export function createLogger(defaultFields: LogFields = {}): Logger {
	return {
		log: (line) => console.log(format(defaultFields, line)),
		debug: (line) => console.debug(format(defaultFields, line)),
		warn: (line) => console.warn(format(defaultFields, line)),
		error: (line) => console.error(format(defaultFields, line)),
	};
}
