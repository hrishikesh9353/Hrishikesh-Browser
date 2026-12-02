# Hrishikesh API

This is the hosted API for signed-in profile sync, HRX AI requests, and support tickets. It uses Supabase Auth to verify user access and Supabase Postgres to save data. The Supabase secret key stays on the server.

## Local health check

1. Fill the Supabase and AI values in `.env.local` for local development. This file is ignored by Git.
2. Run `npm start` from this folder.
3. Open `http://127.0.0.1:3000/health`.

The API requires an authenticated Supabase access token for `/api/*` routes. The account sign-in screen in the browser still needs to be connected to Supabase before users can use profile sync and support reporting.

## Database setup

Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor. The schema has per-user browser profiles, AI conversation records, and support tickets. Row-level security is on; the API verifies the user token before using its server-only secret key.

## Deploy preview

This folder contains a Render Blueprint for a small preview service. Connect the public GitHub repository in Render, choose the root `render.yaml` blueprint, and add each requested environment value in the dashboard. Never put the Supabase secret key or AI key in frontend code or GitHub.

The free web service can sleep while idle, so first requests may be delayed. Use a paid always-on service before relying on it for public users. The hosted AI endpoint must point to a reachable OpenAI-compatible model service; Ollama on the developer's laptop is not reachable by the hosted server.

## HRX AI search, plans, and sync

Run `supabase/schema.sql` after deploying the updated API to create the plan, daily usage, and per-account conversation tables and quota RPC. Set `TAVILY_API_KEY` to enable web search and Deep Research. Configure `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` with test-mode credentials to enable test checkout; set Go/Pro daily limits with `HRX_GO_DAILY_LIMIT` and `HRX_PRO_DAILY_LIMIT`. The desktop app defaults to `https://hrishikesh-api.onrender.com`; use `HRX_API_URL` only when pointing to a different API host. Provider secrets belong only in the backend environment.

Conversation history is stored locally and synced when the user signs in. Sidebar projects, notes, assistants, and reminders currently stay on that device. Connectors open their services; account-data access for each connector needs a separate OAuth integration.
