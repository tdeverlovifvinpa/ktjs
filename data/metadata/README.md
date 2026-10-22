# Article Sidecar Metadata

This directory holds JSON sidecar files describing archived Markdown articles in
`data/legacy/articles/`. One sidecar corresponds to one article, validated against
`schemas/article.schema.json` and `config/content-rules.json`.

Rules for maintaining sidecars:

- Sidecars are additive: never edit, rename, or delete files in `data/legacy/articles/`.
- `originalPath` must point to `data/legacy/articles/<filename>.md`.
- `originalSha256` must be the lowercase SHA-256 of the untouched original file bytes.
- `capturedAt` and `reviewedAt` are real calendar dates in `YYYY-MM-DD` format.
- `id` and `originalPath` must be unique across all sidecar files in this directory.
- Allowed enum values for `source`, `category`, `riskTags`, and `reviewStatus` are
  defined in `config/content-rules.json`.

Validate a sidecar with:

```bash
node --test src/content/schema/schema.test.mjs
```

No sidecar files are committed yet; this directory is reserved for validated metadata.
