import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	buildFilter,
	filterField,
	filterFields,
	withExcluded,
} from './filters.ts';

void describe('filterFields', () => {
	void it('has a filter for every stored field except vectors', () => {
		assert.deepEqual(filterFields.map((f) => `${f.path}:${f.kind}`).sort(), [
			'articleType:keyword',
			'bodyTextPreview.value:text',
			'byline:text',
			'firstPublicationDate:date',
			'headline.value:text',
			'headlineAndStandfirst.value:text',
			'internalRevision:number',
			'keywordTagIds:keyword',
			'pillarId:keyword',
			'sectionId:keyword',
			'standfirst.value:text',
			'storedAt:date',
			'toneTagIds:keyword',
			'webPublicationDate:date',
			'wordCount:number',
		]);
	});

	void it('takes arrays, optionality and enums from the schema', () => {
		assert.equal(filterField('keywordTagIds')?.multiValued, true);
		assert.equal(filterField('sectionId')?.multiValued, false);
		assert.equal(filterField('standfirst.value')?.optional, true);
		assert.equal(filterField('headline.value')?.optional, false);
		assert.deepEqual(filterField('articleType')?.options, [
			'article',
			'liveblog',
		]);
		assert.equal(filterField('articleType')?.suggest, undefined);
		assert.equal(filterField('sectionId')?.suggest, 'sections');
		assert.equal(filterField('pillarId')?.suggest, 'index');
	});
});

void describe('buildFilter', () => {
	void it('builds nothing without filters', () => {
		assert.deepEqual(buildFilter({}), []);
	});

	void it('matches any included keyword, or all of them on multi-valued fields', () => {
		assert.deepEqual(
			buildFilter({
				fields: {
					sectionId: { include: ['world', 'uk-news'], all: true },
					keywordTagIds: {
						include: ['world/ukraine', 'world/russia'],
						all: true,
					},
				},
			}),
			[
				{ terms: { sectionId: ['world', 'uk-news'] } },
				{ term: { keywordTagIds: 'world/ukraine' } },
				{ term: { keywordTagIds: 'world/russia' } },
			],
		);
	});

	void it('excludes keywords, ids and missing fields with must_not', () => {
		assert.deepEqual(
			buildFilter({
				fields: { toneTagIds: { exclude: ['tone/obituaries'] } },
				exists: { byline: true, 'bodyTextPreview.value': false },
				excludeIds: ['a/b'],
			}),
			[
				{ exists: { field: 'byline' } },
				{
					bool: {
						must_not: [
							{ terms: { toneTagIds: ['tone/obituaries'] } },
							{ exists: { field: 'bodyTextPreview.value' } },
							{ ids: { values: ['a/b'] } },
						],
					},
				},
			],
		);
	});

	void it('matches text and ranges, with a date upper bound covering the whole day', () => {
		assert.deepEqual(
			buildFilter({
				fields: {
					'headline.value': ' "climate crisis" -opinion ',
					webPublicationDate: { gte: '2026-01-01', lte: '2026-01-31' },
					wordCount: { gte: '500' },
				},
			}),
			[
				{
					simple_query_string: {
						query: '"climate crisis" -opinion',
						fields: ['headline.value'],
						default_operator: 'and',
					},
				},
				{
					range: {
						webPublicationDate: { gte: '2026-01-01', lte: '2026-01-31||/d' },
					},
				},
				{ range: { wordCount: { gte: 500 } } },
			],
		);
	});

	void it('rejects unknown fields and bad values', () => {
		assert.throws(
			() => buildFilter({ fields: { nope: 'x' } }),
			/unknown field/,
		);
		assert.throws(
			() => buildFilter({ fields: { storedAt: { gte: 'yesterday' } } }),
			/must be a date/,
		);
		assert.throws(
			() => buildFilter({ fields: { sectionId: 'world' } }),
			/Invalid keyword filter/,
		);
		assert.throws(
			() => buildFilter({ exists: { sectionId: true } }),
			/not an optional field/,
		);
	});
});

void describe('withExcluded', () => {
	void it('adds to an existing keyword filter', () => {
		assert.deepEqual(
			withExcluded(
				{ fields: { sectionId: { include: ['world'], exclude: ['sport'] } } },
				'sectionId',
				['uk-news'],
			),
			{
				fields: {
					sectionId: { include: ['world'], exclude: ['sport', 'uk-news'] },
				},
			},
		);
	});
});
