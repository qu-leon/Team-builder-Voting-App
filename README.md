# Team Together

A shared web app for suggesting your next team builder and voting together.

## Start

Requires **Node.js 24 or later** (uses built-in SQLite). No package installation or build step is needed.

```powershell
npm start
```

Open **http://127.0.0.1:3000**. The terminal displays an **organizer key**; keep it private.
The automatically generated key is saved locally and stays the same across restarts.
To supply or rotate it yourself, set `$env:ORGANIZER_KEY = 'your-long-private-key'` before starting.
Do not commit or distribute the key.

## How it works

- Join with your name, then suggest an activity with a category, description, location, and estimated cost.
- Vote for as many activities as you like. Each person gets one vote per activity and can remove it.
- Use the same name when returning or switching devices to reconnect to your existing votes.
- Results are shared across browsers and refresh automatically every 10 seconds.
- Filter to your votes, or sort all ideas by popularity or newest first.
- After the team decides, open **Organizer controls**, choose the decided activity, enter the key, and confirm the reset.
- Reset archives the selected activity and the entire round's vote totals, clears current suggestions and votes, and starts a new round.
- Past events and round results remain available under **Past team builders**. Member identities remain so teammates don't need to rejoin.
- Ties don't automatically select a winner. The organizer chooses the team's final decision.
- Photo uploads are intentionally excluded from this version.

## Sharing with your team

By default, the server listens only on your computer. To share on a trusted LAN:

```powershell
$env:HOST = '0.0.0.0'
$env:PORT = '3000'
npm start
```

Teammates open `http://YOUR-COMPUTER-LAN-IP:3000`. Your computer must remain running, and your firewall may need to allow the port. Do not use `0.0.0.0` as the browser address.

This is a **trusted-team app, not verified authentication**: anyone who knows a name can use that person's voting identity. Everyone with access can view suggestions, names, and archived results. Don't put it directly on the public internet or store sensitive information. For organization-wide hosting, use your company's approved hosting and HTTPS/access-control solution; authenticated sign-in would be a separate feature. The organizer key protects reset, not team membership.

Data is stored in `data/team.db` on the server, not browser storage. Run a single server instance and keep storage on a local disk rather than a network/shared drive. This workspace is inside OneDrive: disable syncing for live database storage, or place the app in a non-synced local folder before using it with your team. Back up the `data` directory **with the server stopped**, and never commit it. No photos or external services are used.

## Verify

```powershell
npm test
```

Tests use isolated SQLite databases and exercise shared multi-voting, vote removal, input validation, organizer authorization, archival reset, stale-round protection, and persistence across server restarts.
