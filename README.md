# kasptrax.com

Kasp's website: releases, links and email updates, built on the renders.nyc design system. Next.js 15 (App Router), React 19 and Tailwind CSS 4.

| Route | Purpose |
| --- | --- |
| `/` | Releases, music links and email signup |
| `/about` | Bio, bookings contact and profiles |
| `/casa` | Private guest guide (not linked or indexed) |
| `/fieldnotes` | Private clothing archive (see `docs/fieldnotes.md`) |
| `/listen` | Private listening notes and their API (see `docs/listen-api.md`) |

```bash
npm install
npm run dev      # http://localhost:3001
npm run lint
npm run build
node --test test/*.test.mjs
```

Design sources, font and image provenance, and how to add a release: `docs/site-design.md`. Email signup variables: `.env.example`.
