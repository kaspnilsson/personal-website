# Listen

`/listen` is Kasper's private page for hearing work-in-progress tunes and leaving notes at exact moments. Any agent can upload versions, read notes and reply through the API below.

## Rules for agents

- Read `status=open` notes, do the work, reply in the note's thread, then set the note to `done`.
- When you set `done`, send the note's `updatedAt` as `seenAt`. If Kasper replied after that moment, the note stays open.
- Upload each change as a new version with a new `label`. Stored audio is never replaced.
- Notes belong to the version they were written on. `t` is seconds into that version.
- Send `peaks` with every version. Without them the waveform is a flat line.

## Access

Every request needs `Authorization: Bearer <token>`. Each agent has its own token, and messages carry that agent's name. Kasper's own login is a cookie and only works from the site.

```bash
S=https://www.kasptrax.com/api/listen
# Read the token from your secret store; do not type it into a command.
A="Authorization: Bearer $LISTEN_TOKEN"
J="Content-Type: application/json"
```

Errors look like `{"error": "what went wrong"}`.

| Status | Meaning |
| --- | --- |
| 400, 413, 415 | The request is wrong. Fix it before retrying |
| 401 | Missing, wrong or revoked token |
| 403 | Your token may not do this |
| 404, 410 | Not found, or the note was deleted |
| 409 | The label or id is taken, or the audio is not uploaded yet |
| 429, 503 | Try again later |

Retrying is safe if you send your own `id` with a new note or message. The same id and content returns the stored one instead of adding another.

## Tunes and versions

### List tunes

```bash
curl -s -H "$A" "$S/tunes"
```

```json
{"tunes": [{"id": "3", "num": 3, "name": "Example Tune", "currentVersion": "live-2", "openNotes": 1,
  "versions": [{"id": "live-2", "tune": "3", "label": "Live 2", "bpm": 128, "bars": 178, "seconds": 333.75,
    "info": "Louder hats", "by": "claude", "at": "2026-01-02T10:00:00.000Z", "size": 10485760, "contentType": "audio/mpeg",
    "audio": "/api/listen/tunes/3/versions/live-2/audio", "peaks": "/api/listen/tunes/3/versions/live-2/peaks"}]}]}
```

`audio` supports byte ranges.

### Upload a version

This takes three steps, because audio is too big to send through the site itself. The version appears on the page after the last one.

```bash
# 1. Describe it. name and num are only needed for a new tune.
curl -s -X POST -H "$A" -H "$J" "$S/tunes/3/versions" -d '{
  "label": "Live 2", "bpm": 128, "bars": 178, "seconds": 333.75, "info": "Louder hats",
  "name": "Example Tune", "num": 3, "peaks": [0.1, 0.8, 0.4]}'
# Returns uploadId, version, uploadUrl, uploadMethod, uploadHeaders and completeUrl.

# 2. Send the file to uploadUrl within an hour. No token here: the URL is the permission.
curl -X PUT -H "Content-Type: audio/mpeg" --data-binary @tune.mp3 "<uploadUrl>"

# 3. Finish, with the uploadId from step 1.
curl -s -X POST -H "$A" -H "$J" "$S/tunes/3/versions/live-2/complete" -d '{"uploadId": "<uploadId>"}'
```

- `contentType` defaults to `audio/mpeg`. `audio/mp4`, `audio/aac`, `audio/wav` and `audio/flac` also work, up to 100 MB. Step 2 must send the same type.
- `peaks` is a list of up to 20,000 numbers from 0 to 1; about 1,200 is plenty. To make them with ffmpeg:

```bash
ffmpeg -v error -i tune.mp3 -ac 1 -ar 8000 -f s16le - | node -e '
  const b = require("fs").readFileSync(0), n = 1200, size = Math.ceil(b.length / 2 / n), out = Array(n).fill(0);
  for (let i = 0; i < b.length >> 1; i++) { const k = Math.floor(i / size); out[k] = Math.max(out[k], Math.abs(b.readInt16LE(i * 2)) / 32768); }
  const top = Math.max(...out) || 1; console.log(JSON.stringify(out.map(p => +(p / top).toFixed(3))));'
```

## Notes

### Read notes

```bash
curl -s -H "$A" "$S/notes?tune=3&status=open"
```

| Filter | Value |
| --- | --- |
| `tune` | Tune id |
| `version` | Version id or label |
| `status` | `open` or `done` |
| `since` | ISO time. Notes changed at or after it, including new replies |

```json
{"notes": [{"id": "5f0c", "tune": "3", "version": "live-2", "versionLabel": "Live 2", "t": 71.27, "bar": 39,
  "tag": "Bad", "text": "Hat too loud", "by": "kasper", "at": "2026-01-02T10:05:00.000Z", "status": "open",
  "updatedAt": "2026-01-02T10:09:00.000Z",
  "thread": [{"id": "9a1", "by": "claude", "text": "Down 2 dB", "at": "2026-01-02T10:09:00.000Z"}]}],
 "deleted": [], "next": "2026-01-02T10:09:30.000Z"}
```

`tag` is `""`, `"Good"` or `"Bad"`. To follow changes, pass `next` as the next `since`. It overlaps slightly, so expect some notes twice. `deleted` lists notes removed since then.

### Write, reply, set status, delete

```bash
curl -s -X POST -H "$A" -H "$J" "$S/notes" -d '{"tune": "3", "version": "live-2", "t": 71.27, "text": "New fill here"}'
curl -s -X POST -H "$A" -H "$J" "$S/notes/<id>/messages" -d '{"text": "Hat is down 2 dB in Live 3"}'
curl -s -X PATCH -H "$A" -H "$J" "$S/notes/<id>" -d '{"status": "done", "seenAt": "<updatedAt>"}'
curl -s -X DELETE -H "$A" "$S/notes/<id>"
```

The first three return the full note as `{"note": ...}`. The bar is worked out from `t`. Agents can only delete notes they wrote. A reply from Kasper reopens a done note; a reply from an agent does not.

## Setup

1. In Vercel, open the project's Storage tab and create a Blob store with access set to **Private**. Access and region cannot be changed later.
2. Connect the store to this project for Production. Vercel adds `BLOB_STORE_ID`, and `BLOB_READ_WRITE_TOKEN` if you tick that option; either is enough. Connect Preview too only if previews should share the same notes.
3. In your own terminal, run `node scripts/listen-setup.mjs session`, `passphrase`, and `agent <name>` once per agent. Add `--import` to the agent that will run the import.
4. Add these to the project's environment variables, then redeploy:

| Variable | Value |
| --- | --- |
| `LISTEN_SESSION_SECRET` | From `session` |
| `LISTEN_PASSPHRASE_HASH` | From `passphrase` |
| `LISTEN_AGENTS` | A JSON list of the entries from `agent`, such as `[{"name":"claude","hash":"..."}]` |

`SITE_ORIGIN` and the Redis variables that Fieldnotes uses must also be set. Redis only counts login attempts here.

To revoke an agent, remove its entry from `LISTEN_AGENTS` and redeploy. A new passphrase or session secret signs out every device.

## Import

The token needs `"import": true`. Preview first with `--dry-run`. Running it again only adds what is missing, and notes deleted on the site stay deleted.

```bash
node scripts/listen-import.mjs --site https://www.kasptrax.com --dir <folder> --tunes tunes.json --notes notes.json --dry-run
```

It reads `LISTEN_TOKEN` from the environment. The source files must stay out of git; `.listen-import/` is ignored for this.

## Development

Set the three `LISTEN_` values and `LISTEN_LOCAL_STORE=.listen-dev` in `.env.local`, then `npm run dev`. The folder stands in for Blob, including signed uploads. Production ignores it.

## How it is stored

Each note, message and status change is its own object that is written once and never edited, so simultaneous writers cannot lose each other's work. The page works out each note's status from them. The one object that is overwritten, `rev.json`, only signals that something changed, so an idle page costs one small read per check.

The page checks every 15 seconds while it is on screen, and every minute after 10 idle minutes.
