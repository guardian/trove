import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseBackfillInput } from './input.ts';

void describe('parseBackfillInput', () => {
	void it('parses a date range and cursor', () => {
		assert.deepEqual(
			parseBackfillInput(
				'{"fromDate":"2026-11-01","toDate":"2026-11-02","cursor":"world/2026/nov/02/x"}',
			),
			{
				fromDate: '2026-11-01',
				toDate: '2026-11-02',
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
				'{"Comment":"Insert your JSON here","toDate":"2026-11-02"}',
			),
			{ toDate: '2026-11-02' },
		);
	});

	void it('rejects invalid input', () => {
		for (const raw of [
			'not json',
			'{"fromDate":"01/11/2026"}',
			'{"fromDate":"2026-02-30"}',
			'{"fromDate":"2026-11-01T00:00:00Z"}',
			'{"fromDate":"2026-11-02","toDate":"2026-11-01"}',
			'{"cursor":""}',
		]) {
			assert.throws(() => parseBackfillInput(raw), /backfill input/i, raw);
		}
	});
});
