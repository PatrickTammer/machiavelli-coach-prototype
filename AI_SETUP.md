# Groq coaching assistant for the multi-user beta

The beta uses `openai/gpt-oss-20b` through a Groq Free account. The browser calls
`/api/chat` on its own Vercel origin. The function verifies the user's Supabase
JWT, reserves durable quota, and returns answer text. The Groq key stays on the
server and the assistant does not read journal entries. Install the pinned npm
dependencies with `npm ci`.

## Enable the beta

1. Keep the Groq account on the Free tier. Do not enable paid billing.
2. Generate a random 32-byte (64 hex character) quota secret. Store the secret
   in the Vercel **Preview** environment as **MACHIAVELLI_QUOTA_SECRET**. Compute
   its SHA-256 hash as hex, hashing the 64-character secret string itself.
3. In the existing Supabase project's SQL Editor, apply
   [supabase/chat-limits.sql](./supabase/chat-limits.sql) and
   [supabase/voice-limits.sql](./supabase/voice-limits.sql), then install the
   matching digest using the following SQL, substituting only the hash.

   ```sql
   insert into public.chat_quota_guard (singleton, token_digest)
   values (true, decode('<64-hex-character SHA-256 digest>', 'hex'))
   on conflict (singleton) do update set token_digest = excluded.token_digest;
   ```

   The database keeps the digest and checks the secret submitted by the API in
   addition to the user's JWT. The old argument-free RPCs are removed. Coordinate
   the SQL migration and server deployment so chat/voice do not encounter the
   obsolete RPC signature. The API fails closed when its secret or migration is
   missing.
4. In Vercel's `machiavelli-coach-prototype` project, configure **GROQ_API_KEY**
   and **MACHIAVELLI_QUOTA_SECRET** as sensitive variables for **Preview**,
   scoped to **feature/supabase-multi-user-beta**, and redeploy the beta. Keep
   both secrets outside GitHub, client configuration, and logs.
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
- Input is capped at 2,000 characters per user message and 16,000 characters of
  recent context. Up to twelve completed exchanges accompany the next message.
- The model uses medium reasoning effort. For personal coaching, it chooses
  discovery, exploration or advice based on the information available. Discovery
  turn responses contain only a focused question. Exploration may add a new
  interpretation or insight. Replies avoid repeating or rephrasing the user’s
  message. Straightforward factual questions and Primer summaries use direct answers. Advice incorporates the conversation and workplace profile
  once enough context is available, or states assumptions for immediate advice.
- Completed chats are saved in account-owned Supabase conversations and can be
  reopened or deleted. New chat, sign-out, account switch, or reload clears the
  open transcript and aborts in-flight replies.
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
then tap stop. The server inspects the audio container and its reported duration
before reserving quota. It accepts up to 2 MiB and allows 0.5 seconds for encoder
padding and timer jitter. A validated recording is sent to Groq for transcription. The
app keeps the audio in memory for the request and does not store it in Supabase
or browser storage. The transcript joins the editable message draft and is
sent to the coaching model only when the user selects Send. Replies remain text.
New chat, sign-out, leaving the chat or hiding the page cancels in-progress voice
input. Enable Groq Zero Data Retention for transcription as well as chat.

## Verification

Run `npm test` with Node.js 24. Run `npm run test:browser` for isolated Chromium
regression checks using local fixtures and intercepted network requests. On macOS
it uses installed Google Chrome; elsewhere set `CHROME_PATH` to a Chromium binary.
Tests use fake credentials and mocked network
responses to check authentication, message validation, quota enforcement,
provider errors, exact-quote validation, incomplete replies, dialogue-mode
rendering and the expanded conversation window. A real Groq response still
needs the deployed secret, SQL migration, and a signed-in browser.

In the deployed beta, manually check conversations such as:

- "My manager is undermining my career." Expect a question about observable
  events. Describe exclusion from leadership meetings and expect a follow-up
  that explores the circumstances before personalized advice.
- "I want a promotion." Provide details across several exchanges about the
  decision maker, criteria and timing. Expect the eventual recommendation to
  use those facts without repeating questions that have already been answered.
- "I have a meeting in ten minutes. Give me one immediate step based on what
  you know." Expect a practical, conditional recommendation.
- "Explain F4.4 and cite a passage." Expect a direct explanation and verified
  evidence, without an intake question.

These checks assess actual model behavior. The mocked tests exercise the
integration and validation, and cannot measure the quality of generated questions.

Official references: [Groq rate limits](https://console.groq.com/docs/rate-limits),
[Groq data controls](https://console.groq.com/docs/your-data),
[Vercel functions](https://vercel.com/docs/functions/runtimes/node-js).

Retrieval v2 requires `supabase/knowledge-v2.sql` and a private units.csv import before deployment. See RAG_SETUP.md for the quality benchmark and quote validation. Groq strict structured output uses one non-streaming call; the server validates and formats evidence before returning NDJSON to the existing chat client.
