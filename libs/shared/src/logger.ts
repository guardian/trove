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

function replacer(_key: string, value: unknown): unknown {
	/** JSON.stringify serialises Error instances as {}, so copy out the useful properties */
	if (value instanceof Error) {
		return {
			name: value.name,
			message: value.message,
			stack: value.stack,
			...(value.cause !== undefined && { cause: value.cause }),
		};
	}
	/** @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Errors/BigInt_not_serializable */
	if (typeof value === 'bigint') {
		return value.toString();
	}
	return value;
}

/**
 * Tries to serialise the logging payload, falling back to progressively smaller subsets
 * of fields if serialisation fails for some reason.
 * */
function format(defaultFields: LogFields, line: LogLine): string {
	const fields = { ...defaultFields, ...line };
	try {
		return JSON.stringify(fields, replacer);
	} catch (error) {
		/** We didn't manage to stringify something in the payload, so let's try again with just the defaultFields, and include the serialisation error */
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
			/** We still didn't manage to serialise something, so let's try again with just the message (which should just be a string) and the serialisation error */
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
