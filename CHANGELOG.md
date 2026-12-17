# Changelog

All notable changes to postline-mcp. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [1.8.0] - 2026-12-16

### Added

- **Reel numbers in `ig_post_insights`** (still 32 tools, read-only): average watch time, total watch time and the share of viewers who skipped in the first 3 seconds. A Reel is asked only for the metrics Instagram reports on Reels, so one request is enough.
- **Followers and non-followers:** one line for the whole account over the last 28 days, saying how many views came from people who don't follow yet. Instagram offers this split for the account only, not per post; the line is left out if Instagram refuses.

Unit-tested; awaiting its first live read. Meta's reference doesn't state the unit of the watch-time metrics, so values above 600 are read as milliseconds.

## [1.7.1] — 2026-12-16

### Fixed
- **`ig_post_insights` hid Meta's reason** when insights were refused, and always pointed at peer research. It now shows Meta's actual error and which permission each sign-in route needs.
- **Instagram Login** now asks for `instagram_business_manage_insights`, so accounts connected that way can read their numbers (reconnect once).

## [1.7.0] — 2026-12-16

### Added
- **`ig_post_insights`** (32 tools, read-only): numbers for the connected account's recent Instagram posts, including ones posted in the app: views, reach, saves, shares, likes, comments, profile visits, follows, and saves plus shares per 100 reached. Reads with the peer research sign-in first (it carries `instagram_manage_insights`), then the posting sign-in; skips metrics Instagram refuses for a post type.

## [1.6.0] — 2026-12-15

### Added
- **Instagram photo stories:** `ig_draft_story` (31 tools) prepares a one-photo story (JPEG; 9:16 fills the screen) for approval; `ig_publish_post` and `ig_schedule_post` publish or schedule it like a post, using `media_type=STORIES`. Stories take no caption, alt text or Collab through the API, and link stickers, polls and music can't be added, which the preview says.

## [1.5.2] — 2026-12-15

### Fixed
- **Peer research on newer Meta apps.** Meta refuses Business Discovery for unified login's system-user token (code 10, seen on the first live run). New optional secret `FACEBOOK_RESEARCH_CONFIG_ID`: a second Facebook Login for Business configuration with a user access token. `peer_research_connect` then opens that sign-in, and `ig_peer_posts` reads with its Page token (user token as fallback). Without it, a code 10 now explains this instead of a generic permissions message.

## [1.5.1] — 2026-12-15

### Added
- **Instagram through unified login.** Meta apps created since 2026 no longer offer "API setup with Instagram login", so 1.5.0's Instagram sign-in couldn't be set up on them. With `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` and the new optional `FACEBOOK_LOGIN_CONFIG_ID`, `ig_connect_account` now opens Facebook Login for Business with that configuration, keeps the business system-user token it returns (it doesn't expire, so it isn't renewed), finds the Instagram account(s) shared with it (assigned accounts, the token's granted account IDs, or Pages with a linked account; never `/me`, which is the system user), and publishes through `graph.facebook.com`.
- The same sign-in turns on peer research: `ig_peer_posts` uses the connected account's token, and `peer_research_connect` hands out the shared sign-in link.

### Unchanged
- Older apps keep using Instagram login when `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` are set (they take priority). Accounts connected that way keep working.

## [1.5.0] — 2026-12-15

### Added
- **Instagram publishing (optional).** With `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` set, postline can publish to Instagram Business or Creator accounts you own, through the Instagram API with Instagram Login (no Facebook Page): photo posts and 2–10 image carousels (JPEG), with caption, per-image alt text and up to 3 Collab invites, published now or scheduled. Same draft → approve → publish rule as LinkedIn.
- 9 Instagram tools: `ig_connect_account`, `ig_list_accounts`, `ig_disconnect_account`, `ig_draft_post`, `ig_publish_post`, `ig_schedule_post`, `ig_list_scheduled`, `ig_cancel_scheduled`, `ig_list_posts`.
- Routes `/instagram/connect/<token>`, `/instagram/callback` and `/ig-media/<random>.jpg` (images Instagram downloads at publish time; deleted straight after, expiring within an hour).
- **Caption check in every Instagram draft preview** (warnings only, never blocks): hook longer than the ~125 characters shown before "more", more than 5 or repeated hashtags, engagement bait, stock AI openers and words, em-dash and emoji density, generic closing questions, links in the caption (not clickable on Instagram), and very short alt text. Adapted from the post-audit checklist in sergebulaev/instagram-skills (MIT).
- **Peer research (optional, read-only):** `peer_research_connect` and `ig_peer_posts` (30 tools) read another Instagram Business or Creator account's public profile numbers and recent posts (captions, hashtag tally, likes, comments, Reels views, engagement rate) through Instagram's Business Discovery, using Facebook Login for Business and a Page linked to your Instagram account. Optional secrets `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`.
- Instagram sign-ins are renewed automatically (on use when close to expiry, and once a day by the cron).

## [1.4.0] — 2026-12-02

### Added
- `reschedule_post` tool (19 tools): moves a scheduled post to a new time without drafting it again. Only the time changes; the text, images and PDF stay exactly as approved. Same limits as `schedule_post` (10 minutes to 90 days ahead, before the sign-in expires), and a carousel must publish within the 60 days its PDF is kept.
- Rescheduling a failed post clears the error and tries it again at the new time.
- A rescheduled post takes the current LinkedIn sign-in when it lasts longer than the one saved with the post, so reconnecting and rescheduling extends how far ahead it can go.

### Changed
- A post that is being published, or is already due, can't be rescheduled.

## [1.3.1] — 2026-11-28

### Changed
- `/feed.json` builds the feed on the first request when none is stored, so posts made before the feed was turned on show right away.
- The public website feed lists the newest 9 Public posts (was 3), so a website can show a full posts section, not just a strip.
- The stored feed records the post limit it was built with, and `/feed.json` rebuilds a feed stored by an older version once, so the change shows without waiting for the next post.

## [1.3.0] — 2026-11-27

### Added
- **Public website feed (optional):** with the `PUBLIC_FEED_MEMBER_ID` secret set, `GET /feed.json` serves that member's newest 3 Public posts made through postline and up to 6 LinkedIn articles, so their own website can show them. Built on change and stored as one KV value (`feed:<member>`), so a request costs one KV read. Off (404) when unset.
- `add_website_article` and `remove_website_article` tools (18 tools), for articles written in LinkedIn's editor, which the API can't publish or read. Neither touches LinkedIn.
- Post records keep the link card of link posts, so a post that shares a LinkedIn article puts that article on the feed.

### Changed
- `edit_post` marks records for posts postline didn't make as unverified (visibility unknown); they never go on the feed.
- README, ARCHITECTURE and PRIVACY describe the feed; the deploy script and CI pass the new optional secret.

## [1.2.0] — 2026-11-15

### Added
- **Image upload link:** `create_image_upload_link` issues a 15-minute page for uploading 1–20 post images (JPEG, PNG or GIF, ≤ 8 MB each, typed by file signature). Each image gets an `upload_id`; images are kept in KV until the post is published or scheduled, at most 60 days.
- `draft_post`: `image` and each entry of `images` take `upload_id` as an alternative to `url`, and uploaded and URL images can be mixed. Previews name uploaded images by file name.

### Changed
- Scheduling an uploaded image saves it with the scheduled post, then deletes the upload.
- README: 16 tools; new capability row marked "awaiting live check". SECURITY.md and PRIVACY.md cover image uploads.

## [1.1.0] — 2026-11-15

### Added
- **Carousels:** `draft_post` takes `document: { upload_id | url, title }` and publishes it as a LinkedIn document post through `/rest/documents` (self-serve `w_member_social`). Document posts retry while LinkedIn processes the PDF.
- **PDF upload link:** `create_pdf_upload_link` issues a one-time, 15-minute page for uploading a carousel PDF (≤ 20 MB, signature-checked). PDFs are kept in KV until used or cancelled, at most 60 days.
- **Multi-image posts:** `draft_post` takes `images` (2–20), published as `multiImage` content.
- **Scheduling:** `schedule_post`, `list_scheduled_posts`, `cancel_scheduled_post`, and a cron trigger (every 5 minutes) that publishes due posts. Approval happens at scheduling time with the exact preview; images and PDFs are frozen then. Times need a UTC offset, 10 minutes to 90 days ahead, and before the sign-in expires. Transient failures retry twice; others are marked failed with the reason.
- `src/crypto.ts`: AES-256-GCM encryption (HKDF from `COOKIE_ENCRYPTION_KEY`) for the token copy a scheduled post needs.

### Changed
- `draft_post` now allows one attachment of any kind; the error message says so.
- README: corrected tool count (15), new capability rows marked "awaiting live check", scheduling and carousel docs. SECURITY.md and PRIVACY.md describe the scheduled-post token copy and uploads.

## [1.0.0] — 2026-11-14

First stable release: a remote MCP connector for Claude that works with your own LinkedIn profile through LinkedIn's official, self-serve API only.

### Added
- **Posting tools:** `draft_post` (preview only), `publish_post` (text, link card or one image), `edit_post` (in place, keeps likes and comments), `delete_post`, `comment_on_post`, `react_to_post` (like, celebrate, support, love, insightful, funny), `get_me`, `list_my_posts`.
- **History import:** `create_import_link` issues a one-time, 15-minute upload link for LinkedIn's data export. Feed posts (`Shares.csv`) and long-form articles (`Articles/*.html`, title, link, publish date, clean text; empty drafts skipped) are parsed in the browser, and only those fields are uploaded. Stored as one KV value per member.
- **Writing in your voice:** `search_my_posts` returns the full text of past posts and articles (imported and published through postline) so Claude can match your style and avoid repeats. `delete_imported_history` removes it.
- **Sign-in:** LinkedIn OAuth (`openid profile w_member_social`) via Cloudflare's `workers-oauth-provider`; Claude's grant expires with the LinkedIn token; owner allowlist (`ALLOWED_MEMBER_IDS`).
- **Safety:** draft → explicit publish flow; destructive tools annotated; LinkedIn "little text" escaping so text publishes verbatim, with real hashtags.
- **CI/CD:** GitHub Actions runs type-check, tests and a dry-run build on every push; deploys from `main` once the `MCP_RESOURCE` variable is set. Secrets are uploaded with the deploy and never printed.
- **Docs:** architecture and debugging guide, Mermaid diagrams, privacy policy, security policy, live test log.

### Verified live (November 14, 2026)
- Publish (text, link card, image), edit, delete, list, comment and reaction, through Claude against LinkedIn's live API.
- Comments and reactions use LinkedIn's unversioned `/v2` endpoints; the versioned `/rest` ones return 403 (partner-only) for self-serve apps.

[1.1.0]: https://github.com/arooj1/postline-mcp/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/arooj1/postline-mcp/releases/tag/v1.0.0
