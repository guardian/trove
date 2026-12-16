import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setPath } from './search.ts';

void describe('setPath', () => {
	void it('keeps sibling fields when adding a nested vector', () => {
		const source = { headline: { value: 'Hello' }, sectionId: 'news' };
		assert.deepEqual(setPath(source, 'headline.embeddings.m', [1, 2]), {
			headline: { value: 'Hello', embeddings: { m: [1, 2] } },
			sectionId: 'news',
		});
		assert.deepEqual(source, {
			headline: { value: 'Hello' },
			sectionId: 'news',
		});
	});
});
