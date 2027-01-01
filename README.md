# Messages web client

Serve this directory as static files on HTTPS or localhost. For development run `python3 -m http.server 8000` here. Deploy the updated Android messaging functions including message-photo before testing. No Supabase Storage bucket is used.

History, drafts, queued sends, avatar choices, agent settings, private chat and logs are local to this browser profile and account. Clearing site data removes them. Existing Android archives cannot be reconstructed from an expired Upstash mailbox. An open tab receives message and receipt signals through a private Realtime socket, with a 30-second recovery check. Keep one tab open for sync and queue retries. Do not run two active agents for the same account on different devices if you want to avoid duplicate replies.

The local agent needs a browser exposing the LanguageModel Prompt API and a supported on-device model. A first private-chat message may trigger a model download. The Android LiteRT binary does not run in the browser. Only the last ten text messages are included. The user controls agent participation per conversation.

Optional public properties in window.APP_CONFIG in config.js:

- googleClientId — Google OAuth web client ID, with the hosting origin authorized and Calendar and Tasks APIs enabled. Tokens live in memory. Disconnect removes browser access.
- firebase — Firebase web app configuration for the same project as the push-device backend.
- vapidKey — public Firebase Web Push key. Without Firebase settings, an open page uses Realtime signals and the recovery check for notifications.

Keep Redis credentials and service account keys on the server. The static bundles can be rebuilt outside the served directory using @supabase/supabase-js 2.109.0, firebase 13.5.1 and esbuild 0.28.2. Bundle the Supabase dist/index.mjs and push-entry.js separately as browser ESM with --bundle --format=esm --minify into supabase.js and push.js respectively.
