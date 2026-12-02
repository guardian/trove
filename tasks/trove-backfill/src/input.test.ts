import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBackfillInput } from './input.ts';

void describe('parseBackfillInput', () => {
	void it('parses a date range and cursor', () => {
		assert.deepEqual(
			parseBackfillInput(
				'{"oldestLastModified":"2026-11-01","newestLastModified":"2026-11-02","cursor":"world/2026/nov/02/x"}',
			),
			{
				oldestLastModified: '2026-11-01',
				newestLastModified: '2026-11-02',
				cursor: 'world/2026/nov/02/x',
			},
		);
	});

	void it('treats an unset or empty input as a full backfill', () => {
		assert.deepEqual(parseBackfillInput(undefined), {});
		assert.deepEqual(parseBackfillInput(''), {});
		assert.deepEqual(parseBackfillInput('{}'), {});
	});

	void it('ignores unknown keys', () => {
		assert.deepEqual(
			parseBackfillInput(
				'{"Comment":"Insert your JSON here","newestLastModified":"2026-11-02"}',
			),
			{ newestLastModified: '2026-11-02' },
		);
	});

	void it('rejects invalid input', () => {
		for (const raw of [
			// Not JSON at all
			'not json',
			// Dates must be YYYY-MM-DD
			'{"oldestLastModified":"01/11/2026"}',
			// Well formatted, but February never has 30 days
			'{"oldestLastModified":"2026-02-30"}',
			// A datetime rather than a date. We only support whole days
			'{"oldestLastModified":"2026-11-01T00:00:00Z"}',
			// The oldest date is after the newest date, so nothing could match
			'{"oldestLastModified":"2026-11-02","newestLastModified":"2026-11-01"}',
			// An empty cursor isn't a CAPI ID
			'{"cursor":""}',
		]) {
			assert.throws(() => parseBackfillInput(raw), /backfill input/i, raw);
		}
	});
});
