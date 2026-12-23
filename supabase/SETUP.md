# Supabase beta setup

This prototype uses Supabase Auth for email/password accounts and Postgres for private journal widgets.

## 1. Create the Supabase project

Create a Supabase project in a US region. Keep the database password in your password manager; it is not used by this browser app.

## 2. Create the journal table

In the Supabase dashboard, open **SQL Editor**, create a query, paste the contents of [schema.sql](./schema.sql), and run it. The migration enables row-level security and limits each account to its own rows.

## 3. Configure email sign-in

In **Authentication → Providers**, enable Email. For a small friends beta, email confirmation can stay enabled; testers will need to confirm their address before signing in.

In **Authentication → URL Configuration**, set the Site URL to the Vercel preview URL for this branch, and add that origin as a redirect URL. After choosing a permanent app domain, add that origin too.

## 4. Add the public client settings

Open [config.js](./config.js) and replace the empty strings with the Project URL and the anon/publishable key from **Project Settings → API**. These are browser-visible values. Do not put the service_role key or database password in this file.

Vercel builds the branch preview from this branch. The app will show a setup message until the URL and anon key are present and the SQL schema has been run.

## 5. Invite beta testers

Share the Vercel preview URL. Testers create their own account from the sign-in screen. Journal widgets are stored per user; the database policies prevent one account from reading or changing another account’s entries.

The coaching chat uses a server-side Groq integration. Follow [AI_SETUP.md](../AI_SETUP.md)
to install the separate quota migration and add the private provider key to Vercel.
Chat text is sent to Groq for replies. Completed conversations are saved privately
by account in Supabase once the chat-history migration is active. Journal widgets
are not included in AI requests.

## 6. Enable optional workplace context

Run [workplace-profiles.sql](./workplace-profiles.sql), then
[workplace-profile-revision.sql](./workplace-profile-revision.sql) in the Supabase SQL Editor.
For an existing beta, the revision migration applies independently and preserves
existing profile content. The
account-specific JSON document stores only the workplace description the user
chooses to save and whether they have seen the optional intake. Row-level
security limits reading, saving, and deleting the document to its owner.
The chat API retrieves the document with the user's verified bearer token and
includes its allowed fields as background when calling Groq. It is kept out of
the shared reference library and its citations. Users can edit or clear the
document from their account. Profile writes check the saved revision to prevent
overlapping sessions from silently replacing a newer saved profile.

## 7. Enable saved conversations

Run [chat-history.sql](./chat-history.sql) before deploying the chat-history UI.
The migration creates account-owned conversations and completed turns, with
row-level security and an idempotent append function that checks the signed-in
account. Deleting a conversation also deletes its turns. Previously unsaved
conversations cannot be recovered from the earlier in-memory prototype.
