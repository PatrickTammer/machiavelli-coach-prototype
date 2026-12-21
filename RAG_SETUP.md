# Curated resource library

Velli searches the private Supabase library before calling Groq. Retrieval v2 uses
complete principles, a larger keyword candidate pool, deterministic relevance
ranking, and one relevant cross-reference hop. It adds no paid API or additional
Groq request. This remains keyword retrieval with vocabulary expansion, not
embedding-based semantic search or fine-tuning.

## Install or upgrade

Run `supabase/knowledge.sql`, then `supabase/knowledge-v2.sql` in the project's SQL
Editor. Existing v1 chunks are retained for rollback. All resource tables use RLS:
only signed-in, non-anonymous beta accounts can read active resources. Only a
trusted database administrator can import, update, or retire resources. RPCs run
with the caller's permissions. No service-role credential is used by the app.

Run the local importer with the pinned `requirements-rag.txt` environment:

```sh
python ingest_knowledge.py \
  --pdf /absolute/path/to/primer.pdf \
  --title "The Operator's Primer" \
  --slug operators-primer \
  --version general-edition-186795c8 \
  --priority 100 \
  --skip-pages 1,2,3,4 \
  --output .rag/primer
```

The importer writes documents.csv, chunks.csv, units.csv, import.private.sql,
and manifest.json. Keep every output and the original PDF out of GitHub and
public storage. `.rag/` and `*.private.sql` are excluded by Git and Vercel.

For an existing v1 library, import only units.csv into knowledge_units using the
Supabase Table Editor. It contains complete principle text, page_blocks JSON,
and cross_references JSON. Leave the generated search_vector to Postgres.
For a new document import documents.csv first, then chunks.csv and units.csv.

For repeatable transactional imports with older versions retired atomically, run
the generated private SQL through a trusted database connection:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f .rag/primer/import.private.sql
```

Never put database URLs, passwords, Groq keys, or service-role keys in source.
Use a new slug for a new resource; use the same slug and a new version when its
PDF changes. Priority 100 is reserved for the canonical Primer. Scans need OCR.
Check the manifest and sample page locations before importing. An administrator
can set a document's active field to false to retire it without deleting history.

## Retrieval and evidence

- Complete principles can span physical PDF pages. Each page block retains exact
  text and its 1-based physical page number. The printed footer can differ.
- Generic documents without principle headings remain page based. Wrapped
  headings are joined. A unit over 20000 characters stops import for review.
- Search returns up to 24 candidates. Relevance ranking emphasizes topic words
  in titles and the principle's opening explanation rather than incidental body
  matches. Weak candidates are excluded. Explicit principle requests are exact
  lookups, including honest no-match behavior for unknown codes.
- At most three distinct principles accompany a reply, with a normal combined
  budget of 18000 characters. Complete units are skipped rather than clipped.
  A relevant cross-reference is fetched from the same document, one hop only.
- Follow-ups use recent user context. Fresh topics do not inherit an earlier
  principle merely because they mention this week. Assistant text is excluded
  from retrieval query construction.
- Groq returns a strict JSON schema, not a streamed draft. Coaching suggestions
  are separate from up to two evidence option IDs. The server extracts short
  literal sentences from physical page blocks, offers those options to the model,
  restricts IDs with the strict response schema, and constructs quotations and
  citations itself. The model cannot generate quotation text or page numbers.
  Invalid quotes are omitted; absent verified evidence is explicitly disclosed.
- Only cited source cards are displayed. Quotes have whitespace normalized for
  PDF line wrapping, but altered words and incorrect page numbers are rejected.
  The check proves that quoted words occur on the indicated page. It does not
  prove that the model selected the most relevant quote or gave correct advice.
- Raw JSON and unverified drafts are never shown. Incomplete or malformed output
  returns a retryable error. Source-attribution text is blocked in suggestion
  fields; source evidence is shown separately by the server.
- Reference text is untrusted data, not instructions. Journals are excluded.
  Existing authentication, request bounds, and durable quotas still apply.
- A search failure returns an explicit error before reserving chat quota or
  calling Groq. No relevant match returns a clear missing-evidence response inviting more
  workplace context or a specific principle. It makes no Groq request and reserves
  no model quota. If evidence exists but the model selects none, general coaching
  is explicitly labeled.

## Quality checks

Run `npm test` and `python -m unittest discover -s tests -p 'test_*.py'`.

`eval/scenarios.json` contains 30 fictional cases with expected principles,
follow-ups, fresh-topic changes, and unsupported questions. Treat these as a
small, hand-labeled development set, not an independent quality guarantee.

After deploying, open `/rag-evaluation.html` on the beta while signed in and
click **Run retrieval checks**. It compares the frozen v1 retriever with v2 using
real Supabase RPCs and the same active library. It reports relevant results at
positions 1 and 3, unsupported-question abstentions, and every case's sections.
No Groq calls or chat quota are consumed. Never embed a JWT in a script or URL.

`eval/replay.mjs` can run an offline approximation with a PRIVATE corpus JSON
whose rows have parsed page_blocks/cross_references, document metadata, and a
positive rank. Candidate selection approximates lexical search and is not a
substitute for the live Postgres evaluation.

Manually review generated replies for supported advice, manager motive
assumptions, sponsorship versus mentorship, requested timing, exact quotations,
and useful actions. Add failures to the development cases. Embeddings or a
learned reranker should be justified by persistent measured retrieval misses;
query-time model hosting, latency, and free-tier limits need a separate plan.
