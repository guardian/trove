# Porting the demo's Search and Like this tabs to content.gutools

The Trove demo (on the [`js/demo`](https://github.com/guardian/trove/tree/js/demo/demo) branch) runs only on an
engineer's laptop, talking to OpenSearch directly with Janus credentials. This compares its Search and Like this tabs
with what [content.gutools](https://github.com/guardian/content.gutools) can offer by calling the Trove API instead.

## The Trove API

- `POST /similar-articles-by-text` and `POST /similar-articles-by-article`, authenticated with `x-api-key`.
- Requests take `k` (1 to 100), one of `searchFields` (`headline`, `standfirst`, `headlineAndStandfirst` or
  `bodyTextPreview`), `filters` (`webPublicationDate` range, `byline`, `sectionId[]`, `pillarId[]`) and `boosts`
  (`webPublicationDate` decay, `sectionId`, `pillarId`).
- Results include the id, score, headline, standfirst, byline, article type, section, pillar, word count, dates, and
  tone and keyword tag ids. They don't include thumbnails or URLs.

## content.gutools

- A Play 3 and Scala 3 backend with pan-domain auth. Its `ApiProxyController` already proxies CAPI with keys from SSM.
- A React 19, TypeScript and Vite client using `@guardian/stand`, with reusable `ContentCard` and `SearchResults`
  components.

## Search tab

| Demo feature                                                              | Via the API                                                                                                                                    |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Semantic text search                                                      | ✅ `similar-articles-by-text`                                                                                                                  |
| Choice of embedded field                                                  | ✅ `searchFields`                                                                                                                              |
| Published date, byline, section and pillar filters                        | ✅                                                                                                                                             |
| Other filters (article type, tags, word count, negation, first published) | ❌ Needs API changes                                                                                                                           |
| Recency decay (Tuning drawer)                                             | ✅ `boosts.webPublicationDate`                                                                                                                 |
| Keyword (BM25) mode                                                       | ❌ Needs API changes, though content.gutools' CAPI search covers keyword search                                                                |
| Image search (upload, paste, URL, or text and image)                      | ❌ Needs a new endpoint                                                                                                                        |
| CAPI comparison column                                                    | ✅ Via content.gutools' CAPI proxy, though the demo also limits CAPI to Trove's backfilled range and shows BM25 ranks and "not indexed" badges |
| Thumbnails and links                                                      | ✅ Looked up in CAPI by id                                                                                                                     |
| Rest of the Tuning drawer (radial, ensemble, fusion, MMR), Inspector      | ❌ Developer tooling, so dropped                                                                                                               |

## Like this tab

| Demo feature                                                                        | Via the API                                               |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Neighbours of an article                                                            | ✅ `similar-articles-by-article`                          |
| Switching field                                                                     | ✅ One request per field                                  |
| Source article card and article picker                                              | ✅ Via CAPI                                               |
| Filters on neighbours                                                               | ✅ The subset above                                       |
| Exclude the article's own section                                                   | ❌ Needs exclusion filters                                |
| theguardian.com onward column (story package, series, popular in tag, CAPI related) | ⚠️ Port `demo/src/onwards.ts` to content.gutools' backend |
| Overlap and Jaccard, links between shared articles, click to hop                    | ✅ Client-side                                            |
| Cosines of the Guardian's picks, per-field ranks                                    | ❌ Need vectors, so dropped                               |
| Random article                                                                      | ❌ Dropped                                                |

## Decisions

- Ship with the current API first, with no API changes.
- Keep the CAPI comparison column, and port the onward column.
- The onward logic can't be shared, so it will be copied with comments linking to its source at a pinned commit.
  `@guardian/dotcom-rendering` is private and unpublished, its decision tree is inline in the React component
  `OnwardsUpper.island.tsx`, and its `ALLOWED_TAGS` is itself a copy of frontend's `onward/related.js`.

## Plumbing

- Trove: a `trove-api-content-gutools-STAGE` API key and usage plan (see [the API README](../api/README.md)).
- content.gutools: the key and Trove's URL in SSM, and a `/api/trove/*` proxy route behind `APIAuthAction`, like the
  live CAPI proxy.
