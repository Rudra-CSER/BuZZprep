# Connect with Claude (MCP server)

buZZprep has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server. Add it to Claude as a custom connector and Claude can read and change your plan for you: "move tonight's DSA block to 9", "I'm on vacation from the 20th to the 24th", "remind me to drink water at 4 every weekday", "mark today's mock interview done".

It acts as your own account, through the same checks as the app, and re-plans your reminders after every change. It can't see your password or your journal.

## Connect it

1. In buZZprep, open **Profile → Connect with Claude** and copy the address (it ends in `/mcp`).
2. In Claude, open **Settings → Connectors** (some apps call it Plugins or Connections) and choose **Add custom connector**. Give it a name, paste the address and save.
3. Claude opens buZZprep's sign-in. Sign in if asked, check that it's your account, and press **Allow**.

To stop it, press **Disconnect** next to Claude under **Profile → Connect with Claude**, or remove the connector in Claude. Changing or resetting your password disconnects every app too.

Meetings and their links belong on your calendar: connect a calendar to Claude separately. buZZprep keeps the routine, study time and prep plan.

## What Claude can do

| Area        | Tools                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Overview    | `get_overview` (today's date, time zone, dashboard), `get_agenda`, `sessions_needing_review`                                      |
| Routine     | `list_routines`, `switch_routine`, `list_activities`, `get_activity`, `add_activity`, `update_activity`, `remove_activity`        |
| One session | `get_session`, `update_session` (done, skipped, note), `move_session`, `postpone_session`, `undo_session_move`, `find_free_slots` |
| Day modes   | `get_day_modes`, `set_day_mode` (busy, low energy, recovery, vacation; one day or a range), `clear_day_mode`                      |
| Study plan  | `get_study_plan`, `set_study_plan`                                                                                                |
| Reminders   | `list_reminders`, `add_reminder`, `update_reminder`, `delete_reminder`                                                            |
| Plan        | `get_plan`, `add_milestone`, `update_milestone`, `remove_milestone`                                                               |

Removing tools are marked as destructive, so Claude asks before using them.

## How it works

- **Transport:** Streamable HTTP at `POST /mcp`, stateless (a fresh server for each request, JSON responses). `GET` and `DELETE /mcp` answer 405.
- **Sign-in:** OAuth 2.1 with PKCE (S256) and dynamic client registration, as Claude's custom connectors expect.
  - `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server` describe the server.
  - `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` are the OAuth endpoints.
  - `/oauth/authorize` sends the browser to the web app's `/connect/authorize` page, where the signed-in user allows or refuses. That page uses `GET /api/v1/mcp/requests/:id` and `POST /api/v1/mcp/requests/:id/approve|deny`.
- **Tokens:** access tokens last 1 hour, refresh tokens 60 days and rotate on every use, codes 10 minutes and work once. Only SHA-256 hashes are stored (`mcp_codes`, `mcp_tokens`). One scope, `buzzprep`.
- **Redirects:** apps may only register redirect addresses on `MCP_REDIRECT_HOSTS` (default `claude.ai,claude.com`), over https.
- **Connected apps:** `mcp_connections`, one per user and app, listed by `GET /api/v1/mcp` and removed by `DELETE /api/v1/mcp/connections/:id`.

## Settings

| Variable             | Default                     | Meaning                                                                                                                                      |
| -------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_SERVER`         | `on`                        | `off` removes `/mcp`, `/oauth/*` and the metadata, and hides the section in Profile.                                                         |
| `MCP_PUBLIC_URL`     | the `PUBLIC_APP_URL` origin | The public address where `/mcp` and `/oauth/*` are reached. Set it when the server has its own address, e.g. `https://prep-api.example.com`. |
| `MCP_REDIRECT_HOSTS` | `claude.ai,claude.com`      | Hosts apps may send the sign-in back to (comma-separated).                                                                                   |

With the web app on Cloudflare, the Worker forwards `/mcp`, `/oauth/*` and `/.well-known/oauth-*` to the server like `/api/*`, so the default address (`https://prep.example.com/mcp`) works once the Worker is deployed. Or point `MCP_PUBLIC_URL` at the server's own address (the tunnel hostname); nothing else needs to change.
