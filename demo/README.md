# Trove demo

A local-only demo and admin panel for Trove vector search. It is **not deployed**, it doesn't use the Trove API, and it will be reworked or removed before proper integration.

It is a small Express server (`src/`, run directly by Node's type stripping) plus a no-build vanilla JS single-page app (`public/`).

## Running

```sh
# Against local docker OpenSearch (see the root README), with the "run Trove locally" Janus creds
npm start -w demo            # uses AWS_PROFILE=capi by default
open http://localhost:4000

# Against PROD OpenSearch, read-only, with the "Run the Trove demo (read-only)" Janus creds (see below)
npm run start:prod -w demo
```

### PROD credentials

The "Run the Trove demo (read-only)" Janus developer policy (`newsroom-ai-trove-demo`, defined in `cdk/lib/trove-demo-access.ts`) only allows assuming the `trove-demo-reader-prod` role. That role can invoke Marengo, read the endpoint and CAPI key from SSM, and, via its own OpenSearch data access policy, only read documents and mappings in `articles-*`.

Paste the developer policy's credentials from Janus into the `capi` profile as usual. `start:prod` sets `TROVE_ASSUME_ROLE_ARN`, so the demo uses them to assume the role itself; the `capi` credentials can't do anything else, so plain AWS CLI commands with them will be refused.

AWS caps chained role sessions at an hour, but the SDK assumes the role again when they expire, so the demo works for as long as the Janus credentials do.

`npm run check-access -w demo` checks those credentials: that everything the demo needs is allowed, and that writing documents, changing mappings and reading other SSM parameters are refused.

| Env var                           | Default                                       | Purpose                                                                           |
| --------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------- |
| `TROVE_STAGE`                     | `LOCAL`                                       | Picks the OpenSearch endpoint                                                     |
| `OPENSEARCH_ENDPOINT`             | from stage                                    | Override the endpoint                                                             |
| `TROVE_INDEX`                     | `articles-v1`                                 | Index or alias to query                                                           |
| `PORT`                            | `4000`                                        |                                                                                   |
| `CAPI_KEY` / `CAPI_KEY_PARAMETER` | SSM `/LOCAL/content-api-trove/trove/capi-key` | Thumbnails, article metadata, filter suggestions and the Search tab's CAPI column |
| `MARENGO_USD_PER_1K_TOKENS`       | `0.00007`                                     | Rough cost estimate on the Telemetry tab                                          |

### Safety

- **Read-only by construction.** The server only issues `_search`, `_count`, document get, mapping and `_cat` calls (filter typeahead uses `_search` aggregations). The Console tab only calls `_search`.
- **Bedrock quota is shared** with the embedder (1000 rpm, 10 concurrent). Query embeddings are cached in memory (toggle on the Telemetry tab). Bench and recall use stored vectors, so they don't call Bedrock, but keep bench concurrency modest against PROD OpenSearch.

### OpenSearch Serverless (PROD) caveats

These have only been tested against local OpenSearch. On AOSS, the following may be unsupported: `knn_score` exact scripts, `_cat/indices`, `method_parameters.ef_search`, radial (`min_score`) search and `random_score`. The server degrades gracefully:

- exact recall falls back to brute force over fetched vectors (needs the filtered set to be ≤10k docs)
- random sampling falls back to the latest articles
- other unsupported calls show an error in their panel rather than breaking the page

## Tabs

The header shows the main tabs. The rest are under **Advanced ▾**.

1. **Search**: two columns. On the left is Guardian search today: CAPI's own `/search`, restricted to the article types and the contiguous span of publication dates that Trove has ingested, so the comparison is fair. The span is worked out from the index, ignoring older articles that only arrived through live updates. Section, tag, article type and published-date filters are passed to CAPI too, and any that CAPI can't express are listed as only applying to Trove. On the right is Trove, with a dropdown as on Like this: k-NN on one of the embedded fields (`headlineAndStandfirst` by default, overriding the Tuning drawer's field and ensemble) or BM25. Search by image (drop, paste or click a card's image button), or paste a Guardian URL to find similar articles. Hover **ⓘ params** in the CAPI column header to see the exact parameters sent to CAPI, or follow **raw ↗** to open the raw CAPI response in a new tab (the link includes your `CAPI_KEY`, so don't share it). CAPI cards are badged with their rank in Trove and in the same query as BM25 in Trove's OpenSearch, or marked as not indexed.
2. **Like this**: pick an article by typing its headline (the box suggests the newest embedded articles whose headline matches, or the newest of all when empty), or paste an id or theguardian.com URL. Then two columns. On the left is what theguardian.com shows under the article. It replays dotcom-rendering's onward logic (story package, then series, then popular in tag, then CAPI related) against the public `theguardian.com/<id>.json?dcr` and `api.nextgen.guardianapps.co.uk` endpoints, so it needs no credentials. On the right are Trove's nearest neighbours: `headlineAndStandfirst` by default, or another embedded field. Picks that appear in both columns are flagged, and **Show links between shared articles** joins them with lines, as on Compare.
3. **Map**: a zoomable map of the latest articles (10k by default): one UMAP layout, built on first use and cached in memory until restart, with named regions that get finer as you zoom in. Hover for thumbnails. Locate a query to see where it lands and where its k-NN results are; results outside the sample are placed with UMAP's transform. Colour by region, pillar, section, age or similarity to the query.

Advanced:

4. **Algebra**: weighted vector arithmetic (e.g. _football − men + women_) and slerp interpolation between two queries.
5. **Compare**: semantic vs hybrid vs lexical side by side, with links between shared results, plus Jaccard and RBO. Below that, pick an article to see the cosine between its embedded fields and whether those fields find the same neighbours.
6. **Index**: coverage, freshness, distributions of sections, pillars and word counts, `_cat/indices` and the mapping.
7. **Vectors**: anisotropy, centred cosine distribution, PCA spectrum, hubness, per-dimension stats, cross-field alignment, and a per-article vector inspector.
8. **Quality & perf**: recall@k against exact search, an ef_search sweep, a QPS benchmark and a concurrency sweep.
9. **Console**: raw query DSL with macros (`{"$embed": "text"}`, `{"$vectorOf": {"id": "…", "field": "headline"}}`).
10. **Telemetry**: embedding latency and cost, cache hit rate, and a log of every OpenSearch request.

The **Tuning** drawer controls everything globally: field, k and candidates, ensemble fields, hybrid fusion (RRF or linear) and BM25 boosts, MMR, recency decay, filter mode (efficient vs post-filter) and filters. The **Inspector** dock shows every OpenSearch request behind the current view, with its DSL and timings.

### Filters

Search, Compare, Like this, Algebra, Map, Quality & perf and the Tuning drawer each have a collapsible **Filters** panel. They all edit the same filters, which are unfiltered by default. The active filters show as removable pills even when the panel is collapsed.

Every field in the `ArticleV1` mapping can be filtered on, because `src/filters.ts` builds the filter list from the datastore mapping and zod schema. A new field gets a filter without any demo changes.

- **Keyword fields** (section, pillar, tone and keyword tags, article type): a typeahead combobox. Values in a field are ORed. Multi-valued fields can match all of them instead. Click a chosen value to exclude it. Sections, tones and keyword tags are suggested from CAPI with the number of indexed articles for each. Without a CAPI key, or before you type, suggestions are the most common values in the index. Press Enter to use a value as typed.
- **Text fields** (headline, standfirst, body preview, byline): a `simple_query_string`, so `"phrases"`, `-not` and `a | b` work. Byline suggests CAPI contributors.
- **Dates and numbers**: from and to, inclusive. A date upper bound covers the whole day.
- **Presence**: whether optional fields such as byline or standfirst must be present or missing.

Keyboard shortcuts: `/` focuses search, `1`–`9` switch tabs, `t` toggles Tuning, `i` toggles the Inspector, and Ctrl/⌘+Enter runs the Console.

## Map snapshot

The API's temporary demo site has a static snapshot of the Map tab, at `/demo/map.html` (see [the API's README](../api/README.md#demo-ui-temporary)). To update it, with the PROD credentials above:

```sh
npm run snapshot:map -w demo
```

It builds the default map (the latest 10,000 articles, `headlineAndStandfirst`), fetches thumbnails from CAPI and writes `api/snapshots/map.json`. That's not in Git: `npm run dev -w trove-api` serves it locally, and you upload it to a stage's demo snapshots bucket with Janus credentials for the `capi` account that can write to it (the demo's read-only credentials can't):

```sh
./scripts/upload-demo-snapshot.sh CODE   # or PROD
```

The API reads it from the bucket on each request, so there's nothing to deploy. The page shows the date it was taken.

## Suggested demo script

1. **Search**: try vague queries (_people we lost recently_, _the planet is overheating_), then French or Spanish ones, and compare them with CAPI's results on the left. Open the Inspector to show the k-NN DSL and timings.
2. **Image search**: click a card's image button, or paste an `i.guim.co.uk` URL. It is the same embedding space as text.
3. **Tuning**: turn on MMR and watch results move. Open **Filters** and add a section from the typeahead, then switch to post-filter in Tuning to show the recall cliff.
4. **Compare** (Advanced): show where semantic and lexical search disagree.
5. **Like this** → **Algebra** → **Map** for the "wow" factor.
6. **Vectors** and **Quality & perf** for the experts: anisotropy, hubness, the ef_search/recall trade-off and QPS.
7. Finish in the **Console**: edit live DSL with `$embed`.
