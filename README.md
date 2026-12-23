# Private chat test website

This is a small browser tester for Supabase Auth, the private chat schema/RPC, and the `send-message`, `get-pending`, and `ack-message` Edge Functions.

## One-time project setup

1. Apply both SQL migrations in `supabase/migrations/` (via SQL Editor, or `npx supabase db push` after linking).
2. Configure Supabase Auth email confirmation as desired. If confirmation is enabled, confirm each test account before signing in.
3. Deploy the three Edge Functions and configure the Upstash URL/token as Edge Function secrets.
4. Serve this folder locally over HTTP. From the repository root run `python3 -m http.server 8000`; open `http://localhost:8000/web/`.
5. Enter the project URL and publishable/anon key in the page. The key is public client configuration; never enter a service role key.

## Two-account test

1. Use a normal browser window for account A: connect, sign up, sign in, choose a username, and save profile. Copy the shown user ID from Activity.
2. Use a private/incognito window for account B: connect, sign up, sign in, save profile, and copy its user ID.
3. In account A, enter B's user ID and click **Create private chat**. The RPC creates a chat with exactly those two members. Copy the resulting chat ID from the field or Activity.
4. In A, enter the chat ID and B's user ID, then send a message.
5. In B, call **Get pending**, then mark the message delivered/read.

No chat message payloads are written to Postgres. The browser retains the auth session in Supabase's browser storage; use this only as a development tester.
