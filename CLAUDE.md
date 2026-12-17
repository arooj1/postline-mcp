# postline-mcp

A public, MIT-licensed remote MCP connector that lets Claude draft, publish, schedule, edit
and delete posts on the owner's own LinkedIn profile using **LinkedIn's official API only**.
Runs as a Cloudflare Worker and is connected as a custom connector in Claude (web, phone,
desktop). Optionally it also posts to the owner's Instagram Business or Creator accounts and
reads their post insights (see Instagram below). Version 1.8.0; copyright Arooj Qureshi. Not
affiliated with LinkedIn or Meta.

This repo is public: keep private business details and anything confidential out of it,
including this file.

## Rules that are never broken (also in CONTRIBUTING.md)

1. **Official LinkedIn API only.** No scraping, browser automation, cookies or stored
   passwords.
2. **Honest scope.** If LinkedIn's self-serve API does not allow it, say so in the README
   instead of working around it. Reading the feed, others' posts or analytics, posting as a
   Company Page, polls and articles are out of scope.
3. **Nothing publishes without the user's OK.** Claude drafts, the user previews and
   confirms; scheduling approval happens at scheduling time with the exact preview. Tools
   that change LinkedIn must be annotated as such.
4. **Claude never sees the LinkedIn token.** Claude holds only a key to the Worker. Every KV
   key starts with the member ID; the token copy a scheduled post carries is encrypted
   (AES-256-GCM via `src/crypto.ts`).

## Layout

`src/index.ts` (routing, the 32 tools, cron publisher), `src/linkedin.ts` (the only file that
talks to LinkedIn; fix API changes here), `src/tools.ts` (tool logic, no Cloudflare
dependencies so it is unit-testable), `src/store.ts` (KV), `src/linkedin-handler.ts` (sign-in
pages), `src/importer.ts` + `src/import-page.ts` (history import), `src/crypto.ts`, `src/feed.ts` (optional public website feed at `/feed.json`),
`test/` (fake LinkedIn and fake KV; never call the real API from tests),
`docs/ARCHITECTURE.md`, `docs/phase-0-results.md`, `CHANGELOG.md`.

## Commands

- `npm install`, then `npm run check` (type-check + unit tests; CI runs the same).
- `npm run dev` (port 8788), `npm run deploy` or `scripts/deploy.mjs`.
- When tools are added or removed, update the tool count in the README and
  `docs/ARCHITECTURE.md`, and add a CHANGELOG entry (Keep a Changelog, SemVer).

## Config and secrets

- Worker secrets: `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY`,
  `ALLOWED_MEMBER_IDS` (optional at first) and `PUBLIC_FEED_MEMBER_ID` (optional; turns on
  `/feed.json` for that one member). Never put them in `wrangler.jsonc` or the repo.
- `MCP_RESOURCE` (the deployed `/mcp` URL) is a repository **variable**; deploys only run in
  a repo that sets it, so forks never deploy. `LINKEDIN_VERSION` (YYYYMM) must be bumped
  before LinkedIn retires the version (about a year).
- CI/CD (`.github/workflows/ci.yml`): check on every push (type-check, tests, dry-run build);
  deploy from `main` after checks pass. Uses `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID` repository secrets.
- The scheduled-post cron runs every 5 minutes; stay inside Cloudflare free-plan KV limits.

## Status (as of 2026-11-15)

Verified live through Claude on 2026-11-14: text, link, image, image upload, carousel (PDF),
multi-image, scheduling, edit, delete, list, comment and reaction. History import is
unit-tested and awaiting its first live run. Image upload (v1.2.0) was awaiting a live check
at the last update.

## Rescheduling (v1.4.0, 2026-12-02)

`reschedule_post` changes only `publishAt` of a scheduled post; the content is never touched, so
rule 3 holds without a new preview (editing a scheduled post's text would need one and is a
separate, unbuilt tool). It refuses posts that are publishing or already due (the cron could be
picking them up), resets a failed post, keeps a carousel inside its PDF's 60-day KV lifetime, and
re-encrypts the token only when the current sign-in outlasts the stored one. Unit-tested;
awaiting its first live check.

## Public website feed (v1.3.0, 2026-11-27)

`/feed.json` lists the feed member's newest 9 **Public** postline posts (3 before v1.3.1) and up to 6 LinkedIn
articles (hand-added with `add_website_article`, linked from a public post, or in the imported
history). It is rebuilt on every change and stored as one KV value, so serving it never uses
KV list calls. Never put connections-only posts, or edited posts of unknown visibility, in it.
LinkedIn articles still can't be published through the API; the feed only lists their links.
Live for the owner since 2026-11-28 (the `PUBLIC_FEED_MEMBER_ID` repo secret was missing until then,
so `/feed.json` returned 404). If no feed is stored, the first request builds one.
The stored feed records the `postLimit` it was built with; `/feed.json` rebuilds a stored feed
with a different limit once, so changing `FEED_POST_LIMIT` takes effect on the next request.

## Instagram (v1.5.0 and 1.5.1, 2026-12-15, optional)

Publishing to Instagram Business or Creator accounts the user owns, through the **Instagram API
with Instagram Login** (official API only; no Facebook Page; Standard Access, so no app review for
own accounts). Rules 1 to 4 apply to Instagram exactly as to LinkedIn. Identity stays LinkedIn;
Instagram accounts are stored under the member ID, tokens encrypted. Files: `src/instagram.ts` (the
only file that talks to Instagram), `src/ig-store.ts`, `src/ig-audit.ts` (caption check in the draft preview, warnings only), `src/ig-tools.ts` (9 `ig_*` tools and the
cron publisher), routes in `src/linkedin-handler.ts`; tests `test/instagram.test.ts`. Optional
secrets `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (and var `INSTAGRAM_VERSION`, default `v26.0`).
**Unified login (v1.5.1, 2026-12-15):** Meta apps made since 2026 offer only unified login, so
Instagram also connects through Facebook Login for Business with a configuration ID (secret
`FACEBOOK_LOGIN_CONFIG_ID` plus the two `FACEBOOK_APP_` secrets); the token is a business
system-user token on `graph.facebook.com`, doesn't expire, and also serves peer research. Accounts
carry `host: "facebook"`; `INSTAGRAM_APP_ID` takes priority when set. Tests `test/unified.test.ts`.
**Live 2026-12-15:** unified sign-in connected the owner's account. Business Discovery refused the
system-user token (code 10), so v1.5.2 adds `FACEBOOK_RESEARCH_CONFIG_ID` (a user-token
configuration) for peer research. **Publishing live 2026-12-16:** a carousel scheduled through Claude
published on time by the cron. Stories not yet tried live.
**Peer research** (same release, optional, read-only): `src/facebook.ts` + `src/peer-tools.ts`, tools `peer_research_connect` and `ig_peer_posts` (Instagram Business Discovery through Facebook Login for Business and a Page linked to the user's Instagram account; secrets `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, var `FACEBOOK_VERSION` default `v25.0`; nothing read is stored; tests `test/peer.test.ts`).
Scope: JPEG photo and 2–10 image carousels, photo stories (v1.6.0, `ig_draft_story`, no link stickers through the API), alt text, up to 3 Collab invites, now or
scheduled. Read-only post insights (v1.7.0, `ig_post_insights`; v1.7.1 shows Meta's reason when refused; live 2026-12-16 once the peer research configuration included instagram_manage_insights; Meta returned code 10 until then). Reel numbers (v1.8.0, 2026-12-16): watch time, early skips, and an account-level followers / non-followers views line in `ig_post_insights`; unit-tested, awaiting first live read (watch-time unit assumed milliseconds above 600). Not built: Reel publishing, video stories, comments.

## README style (2026-12-16)

The README is a showcase, not only reference docs. Its top keeps: the platform strip
(`LinkedIn ✅ · Instagram ✅ · What's next? 🤔` with a link to suggest the next platform), a
short first-person intro, "What you can ask Claude" (plain-language example prompts), and an
"At a glance" table comparing platforms. Technical detail sits below. When a platform or a
major feature is added, update the strip, the examples, the glance table, the per-platform
capability table, the roadmap and "What's next?" in the same change.

## Keeping this file current

When a rule, layout or status changes, update this CLAUDE.md in the same change.
