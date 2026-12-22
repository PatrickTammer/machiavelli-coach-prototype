# Groq coaching assistant for the multi-user beta

The beta uses `openai/gpt-oss-20b` through a Groq Free account. The browser calls
`/api/chat` on its own Vercel origin. The function verifies the user's Supabase
JWT, reserves durable quota, and returns answer text. It does not expose the Groq
key or read journal entries. No new npm dependencies are required.

## Enable the beta

1. Keep the Groq account on the Free tier. Do not enable paid billing.
2. In the existing Supabase project's SQL Editor, run
   [supabase/chat-limits.sql](./supabase/chat-limits.sql). This adds only a new
   counter table and an authenticated quota function; existing journal policies
   are unchanged. The API refuses inference if the migration is missing.
3. In Vercel's `machiavelli-coach-prototype` project, add **GROQ_API_KEY** as a
   sensitive environment variable for **Preview**, scoped to
   **feature/supabase-multi-user-beta**. Never put it in GitHub or `config.js`.
4. Redeploy the latest beta branch commit after saving the environment variable.
5. In Groq Console's Data Controls, enable Zero Data Retention. Normal inference
   still transmits chat content to Groq; do not describe the service as local.
6. Sign into the beta preview, open **Talk it through**, and send a non-sensitive
   test message. Confirm that a checked reply appears and a follow-up uses prior context.

The production/main site is separate and is not changed by this beta setup.
The function defaults to the public Supabase URL/key in the existing beta. If
those change, update the defaults or set server-only `SUPABASE_URL` and
`SUPABASE_ANON_KEY` overrides to match `supabase/config.js`. Never use a
service-role key for this integration.

## Usage and privacy

- Quotas: 10 requests per user per UTC day, 80 requests per app per UTC day,
  and 8 per minute app-wide. Counters are atomic in Postgres across function
  instances. Failed provider attempts count conservatively. Quota errors roll
  back all counter increments. Groq's token/request quotas may stop requests
  earlier. Staying on Groq Free prevents paid inference overages.
- Provider quota is shared with any other application using the Groq account.
- Input is capped at 2,000 characters per user message and 8,000 characters of
  recent context. Only up to five completed turns accompany the next message.
- Chats remain in page memory, not Supabase or localStorage. New chat, sign-out,
  account switch, or reload clears the transcript and aborts in-flight replies.
- Journal notes are never automatically included. Only chat text and the
  retrieved reference passages go to Groq. See [RAG_SETUP.md](./RAG_SETUP.md) for
  the private resource import and citation workflow.
- The server never logs prompts, model responses, JWTs, or provider keys.
  Review hosting/provider platform logging and retention separately.
- The assistant has no tools and cannot execute actions. Its advice can be wrong.
- The API returns useful errors for missing setup, expired login, exhausted
  quotas, connection loss, and incomplete responses. It never falls back to
  scripted coaching or a paid model. When the library has no relevant result,
  the model can still answer from conversation and optional workplace context.
  Primer summaries use the existing learning curriculum outline. Exact source
  quotations remain restricted to verified retrieved passages.

## Voice input

Apply [supabase/voice-limits.sql](./supabase/voice-limits.sql) after the chat
quota migration. The separate authenticated quota allows 10 transcriptions per
user per UTC day, 80 per app per UTC day, 25 per app per hour and 8 per minute.
The same server-only `GROQ_API_KEY` is used by `/api/transcribe` for Whisper
Large V3 Turbo. Groq's own free-tier frequency and audio-duration limits apply.

On supported HTTPS browsers, tap the microphone, record for up to 60 seconds,
then tap stop. A recording (up to 2 MiB) is sent to Groq for transcription. The
app keeps the audio in memory for the request and does not store it in Supabase
or browser storage. The transcript joins the editable message draft and is
sent to the coaching model only when the user selects Send. Replies remain text.
New chat, sign-out, leaving the chat or hiding the page cancels in-progress voice
input. Enable Groq Zero Data Retention for transcription as well as chat.

## Verification

Run `npm test` with Node.js 24. Tests use fake credentials and mocked network
responses to check authentication, message validation, quota enforcement,
provider errors, exact-quote validation, and incomplete replies. A real Groq
response still needs the deployed secret, SQL migration, and a signed-in browser.

Official references: [Groq rate limits](https://console.groq.com/docs/rate-limits),
[Groq data controls](https://console.groq.com/docs/your-data),
[Vercel functions](https://vercel.com/docs/functions/runtimes/node-js).

Retrieval v2 requires `supabase/knowledge-v2.sql` and a private units.csv import before deployment. See RAG_SETUP.md for the quality benchmark and quote validation. Groq strict structured output uses one non-streaming call; the server validates and formats evidence before returning NDJSON to the existing chat client.
