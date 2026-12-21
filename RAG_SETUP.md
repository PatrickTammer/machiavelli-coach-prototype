# Curated resource library

Velli retrieves relevant PDF passages from Supabase before calling Groq. It uses
Postgres full-text search with heading weights and small vocabulary expansions.
There is no paid embedding API, extra Groq query-rewrite call, or fine-tuning step.
This is keyword retrieval, not vector or semantic search. Test paraphrased queries
before expanding the library; semantic retrieval can be added later if needed.

## Database and first import

Run [supabase/knowledge.sql](./supabase/knowledge.sql) in the existing project's
SQL Editor. Both resource tables use row-level security. Signed-in, non-anonymous
beta accounts can read active resources. Only database administrators can import,
edit, or retire them. The search function runs with the caller's permissions.

The source PDF, extracted text, CSV files, and private import SQL must stay out of
the public GitHub repository. The `.rag/` directory is ignored by Git and Vercel.
The public migration and import script contain no source text or credentials.

Install [requirements-rag.txt](./requirements-rag.txt) in a local Python virtual
environment, then run:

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

For the initial import, the Supabase Table Editor can import `.rag/primer/documents.csv`
into `knowledge_documents`, followed by `chunks.csv` into `knowledge_chunks`.
Leave generated `search_vector` values to Postgres. Do not import data into a
publicly readable bucket or commit the CSV files.

The importer also produces `import.private.sql`, which supports repeatable,
transactional imports and atomically retires earlier versions of the same slug.
Run that private file using a trusted database connection for later updates.
For example, with `DATABASE_URL` set securely in the local shell:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f .rag/primer/import.private.sql
```

Never put the database URL, password, Groq key, or service-role key in source code.

## Adding or revising a resource

Use a distinct slug for a new resource. Use the same slug with a new version for
a revision. `--priority 100` is reserved for the canonical Primer; supplementary
resources can use the default 50. Omit `--skip-pages` unless the new PDF's cover or
contents should be excluded. Check the manifest, page locations, and a sample of
passages before importing. Scanned documents need OCR before this text pipeline.

No app deployment or retraining is needed when the database library changes.
To retire a resource, an administrator can set its `active` field to false.
Earlier versions remain stored for rollback but are excluded by the read policies.

## Citations and limits

- Citations use 1-based physical PDF pages, including the cover in the page count.
  The PDF's printed page label can differ. The UI explicitly labels citations
  `PDF p.` to avoid confusing the two systems.
- Passages stay within one page and one detected principle. Long passages have
  overlapping chunks. Cover and contents pages are excluded from the Primer index.
- Typography normalization joins discretionary line-break hyphenation and replaces
  em dashes with hyphens; the words and physical page locations remain unchanged.
- At most three passages, from distinct pages, accompany an answer. The model gets
  a bounded excerpt plus source metadata. Journal entries are excluded.
- Expandable source cards show the retrieved text, section, edition, and page.
  Inline reference numbers are validated against retrieved passages. The cards
  verify the citation target, not the truth of every model-generated inference.
- No matches produces general coaching with instructions to acknowledge missing
  source support. A failed search returns an explicit error before reserving chat
  quota or calling Groq. The app does not silently claim document grounding.
- Existing per-user and shared chat quotas still apply. Reference text consumes
  input tokens, so Groq's free token allowance may be reached sooner.

## Verification

Run `npm test` and `python -m unittest discover -s tests -p 'test_*.py'`.
After deployment, test a principle outside Module M1, a paraphrased workplace
question, a follow-up, and an unrelated question. Expand citations and compare
their PDF pages with the original. Also verify that anonymous requests cannot
read the library and authenticated accounts cannot write to it.
