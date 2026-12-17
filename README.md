<img alt="postline-mcp: Claude drafts. You approve. An animated flow of three posts: one published now, one scheduled, one sent back for a revision. None gets past the gate without you." src="assets/postline-flow.svg" width="100%">

# postline-mcp

[![CI](https://github.com/arooj1/postline-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/arooj1/postline-mcp/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-FDE047?labelColor=111214)](LICENSE) [![Official APIs only](https://img.shields.io/badge/official%20APIs-only-FDE047?labelColor=111214)](#why-this-exists) [![Changelog](https://img.shields.io/badge/changelog-v1.7.1-FDE047?labelColor=111214)](CHANGELOG.md)

<h3 align="center">LinkedIn ✅ &nbsp;&nbsp;·&nbsp;&nbsp; Instagram ✅ &nbsp;&nbsp;·&nbsp;&nbsp; What's next? 🤔</h3>
<p align="center">One connector. Claude writes your posts, you approve them, postline publishes them.<br><a href="https://github.com/arooj1/postline-mcp/issues/new?title=Next%20platform%3A%20">Which platform should come next? Tell me →</a></p>

I wanted Claude to post on my LinkedIn. I did not want to hand it my password.

So I built postline: an open-source connector that turns Claude into your social media ghostwriter. It drafts, schedules and publishes on **your own** accounts, through each platform's official API, and nothing goes out until you say yes. It started with LinkedIn. Then I needed the same thing for Instagram, so now it does Instagram too.

A good ghostwriter writes the words. You still sign them.

## What you can ask Claude

Once postline is connected, you just talk to Claude. A few things people ask it:

| You say | What happens |
|---|---|
| *"Draft a LinkedIn post about yesterday's talk and schedule it for Tuesday 8:30am."* | Claude shows you the exact post and the time. You say yes, and it goes out on Tuesday. |
| *"Turn these slides into a LinkedIn carousel."* | Your PDF becomes a swipeable carousel post. |
| *"Write it in my voice. Check what I've posted before."* | Claude reads your past posts first, so it sounds like you and doesn't repeat you. |
| *"Post these four product photos to Instagram as a carousel, with alt text."* | A preview, a caption check (hook, hashtags, links), then it posts when you approve. |
| *"Make a story from this photo for Friday evening."* | A one-photo Instagram story, scheduled. |
| *"How did my last ten Instagram posts do?"* | Views, reach, saves, shares, likes, comments and follows for each post. |
| *"What are similar shops posting on Instagram?"* | Public posts and numbers from other Business accounts, read-only. |
| *"Show my latest posts on my website."* | Your site reads a small public feed of your LinkedIn posts and articles. |

## At a glance

| | LinkedIn | Instagram |
|---|---|---|
| **Post** | Text, link card, image, 2–20 images, PDF carousel | Photo, 2–10 photo carousel, photo story |
| **Schedule** | ✅ Schedule, move to a new time, cancel | ✅ Schedule, cancel |
| **After it's live** | ✅ Edit text, delete, comment, react | Not built |
| **Your numbers** | ❌ LinkedIn keeps analytics closed | ✅ Views, reach, saves, shares and more |
| **Learn your voice** | ✅ Import and search your post history | Not built |
| **Look at peers** | ❌ Not offered by LinkedIn | ✅ Other Business and Creator accounts' public posts |
| **Your website** | ✅ Public feed of your posts and articles | Not built |
| **Status** | Live since Nov 14, 2026 | Live since Dec 16, 2026: first scheduled carousel went out on time |

> **Version 1.7.1.** What changed in each release is in the [changelog](CHANGELOG.md); live test results are in [docs/phase-0-results.md](docs/phase-0-results.md).
>
> Not affiliated with, endorsed by, or sponsored by LinkedIn Corporation or Meta Platforms, Inc. LinkedIn is a trademark of LinkedIn Corporation. Instagram is a trademark of Meta Platforms, Inc.

## Why this exists

Several LinkedIn and Instagram tools for AI already exist. Some drive your logged-in browser session or ask for your password. That breaks the platforms' terms, and the prize for it is a restricted account. Others only run locally in Claude Desktop.

I'll admit the browser route is tempting. It can do almost anything. It is also a ghostwriter holding your house keys.

postline-mcp is built on three rules:

1. **Official APIs only.** No scraping, no browser automation, no stored passwords.
2. **Honest scope.** The tables below say exactly what each platform allows. If a platform doesn't allow it, this tool doesn't pretend to do it.
3. **Nothing publishes without your OK.** Claude drafts, you preview, you confirm.

It's not "AI that posts for you." It's "AI that drafts for you, and waits."

## What it can and can't do

Each platform's API is a short list. Here it is in full, including the parts they say no to.

### LinkedIn

| Capability | Status | Why |
|---|---|---|
| Publish a post (text, link card, or one image) to your profile | ✅ Verified live | Self-serve `w_member_social` permission |
| Publish a carousel (PDF document post) to your profile | ✅ Verified live | Same permission, via LinkedIn's `/rest/documents` upload |
| Publish 2–20 images in one post | ✅ Verified live | Same permission, `multiImage` content |
| Upload post images from your computer (no public URL needed) | ✅ Verified live | An upload link to your own Worker, like the PDF one |
| Schedule posts, list and cancel them | ✅ Verified live | LinkedIn's API has no scheduling, so your Worker publishes them with a cron trigger |
| Move a scheduled post to a new time | ✅ Built | Only the time changes in your Worker's storage; the post stays exactly as you approved it |
| Comment on / react to a post (by link) | ✅ Verified live | Same permission, via LinkedIn's `/v2` endpoints (the newer `/rest` ones are partner-only for these) |
| Delete your own post | ✅ Verified | Same permission |
| Edit your own post's text (in place, keeps likes and comments) | ✅ Verified | Same permission; `PARTIAL_UPDATE` on `/rest/posts` |
| List your posts | ✅ Verified live | Posts made through postline, plus any imported history |
| Show your public posts and LinkedIn articles on your own website | ✅ Live (optional) | Your Worker serves a small public feed, `/feed.json`, built from posts made through postline |
| Import your post and article history and search it | ✅ Built | From LinkedIn's "Get a copy of your data" export (`Shares.csv` and `Articles/`), via a one-time upload link |
| Read your feed, others' posts, comments, analytics | ❌ Not possible | `r_member_social` is closed by LinkedIn |
| Post as a Company Page | ❌ Not in v1 | Requires LinkedIn partner approval |
| Polls, articles, newsletters, live events | ❌ Not possible | Not offered in LinkedIn's self-serve API |
| Read your data via the DMA Portability API | ❌ EU/EEA/Swiss members only | LinkedIn restricts it by profile location |

### Instagram (optional)

| Capability | Status | Why |
|---|---|---|
| Connect your own Business or Creator account | ✅ Verified live (unified login) | Meta's unified login on newer Meta apps, or Instagram Login on older ones; see [setup](#instagram-setup-optional) |
| Photo posts and 2–10 photo carousels, with caption, alt text and up to 3 Collab invites, now or scheduled | ✅ Verified live (a scheduled carousel, Dec 16, 2026) | `instagram_business_content_publish` |
| Photo stories (one JPEG, 9:16), now or scheduled | ✅ Built, awaiting first live post | Same permission, `media_type=STORIES`; no caption, link sticker, poll or music through the API |
| Your posts' numbers: views, reach, saves, shares, likes, comments, profile visits, follows | ✅ Verified live | `instagram_manage_insights` (or `instagram_business_manage_insights` on Instagram Login); read-only |
| Reel numbers: average and total watch time, skipped in the first 3 seconds; account views from followers and non-followers (28 days) | 🧪 Unit-tested, awaiting first live read | Same permission; read-only. Instagram gives the followers split for the whole account only, not per post |
| Peer research: another Business or Creator account's public numbers and recent posts | ✅ Built | Instagram's official Business Discovery; read-only, nothing stored |
| Reels, video stories, music, location and product tags | ❌ Not built | Reels need video hosting larger than this Worker keeps |
| Edit, delete or reschedule after posting; comments and DMs | ❌ Not built | postline publishes and reads numbers; the rest needs more permissions |
| Hashtag post counts, or reading personal accounts | ❌ Not possible | Not offered by the API; personal and age-gated accounts return nothing |

## How it works

Three parties: Claude, **your own** Cloudflare Worker (this code), and the platform (LinkedIn, and Instagram if you turn it on). Claude never sees your LinkedIn or Instagram token. It only holds a key to your Worker: the ghostwriter gets a desk, not your wallet.

<img alt="How postline works: Claude talks to your own Cloudflare Worker. A publish goes through tools.ts and linkedin.ts to LinkedIn's API, a saved draft goes through store.ts to Cloudflare KV, and sign-in goes through linkedin-handler.ts. Claude never sees your LinkedIn token." src="assets/how-it-works.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
flowchart TB
    Claude(["Claude<br/>web · desktop · mobile"])
    subgraph Worker["Your Cloudflare Worker"]
        direction TB
        index["index.ts<br/><i>front door and routing</i>"]
        handler["linkedin-handler.ts<br/><i>sign-in pages</i>"]
        tools["tools.ts + ig-tools.ts + peer-tools.ts<br/><i>the 32 tools</i>"]
        li["linkedin.ts<br/><i>calls LinkedIn's API</i>"]
        ig["instagram.ts + facebook.ts<br/><i>call Meta's APIs (optional)</i>"]
        store["store.ts<br/><i>drafts and post records</i>"]
        index --> handler
        index --> tools
        handler --> li
        tools --> li
        tools --> ig
        tools --> store
    end
    LinkedIn[("LinkedIn API")]
    Meta[("Instagram / Meta APIs")]
    KV[("Cloudflare KV")]
    Claude -- "MCP over HTTPS" --> index
    li --> LinkedIn
    ig --> Meta
    store --> KV
```

</details>

Each file has one job, which keeps changes and failures local:

- **`linkedin.ts`** is the only file that talks to LinkedIn, and **`instagram.ts`** the only one that publishes to Instagram. When a platform changes its API, there is one file to fix.
- **`tools.ts`** has no Cloudflare dependencies, so all of it can be unit-tested with a fake LinkedIn.
- **`store.ts`** hides how data is stored. Every key starts with your LinkedIn member ID.
- **`linkedin-handler.ts`** holds the sign-in pages. Setup mistakes surface here, separately from tool errors.

### LinkedIn sign-in (once, then about every 60 days)

The Worker does OAuth twice. It is a **client** to LinkedIn, getting your token, and a **server** to Claude, issuing Claude its own key.

<img alt="Sign-in, step by step: Claude asks your Worker to authorize, you approve and sign in to LinkedIn, your Worker exchanges the code for a token, reads your member ID, checks the allowlist, and gives Claude its own key." src="assets/sign-in.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant C as Claude
    participant W as Your Worker
    participant L as LinkedIn
    C->>W: GET /authorize
    W-->>You: Consent page
    You->>W: Approve
    W->>L: Redirect to LinkedIn sign-in
    You->>L: Sign in, Allow
    L->>W: GET /callback?code=…
    W->>L: Exchange code for access token
    W->>L: Read profile (member ID)
    W->>W: Check ALLOWED_MEMBER_IDS
    W-->>C: Redirect back with a one-time code
    C->>W: POST /token
    W-->>C: Claude's key (expires with the LinkedIn token)
```

</details>

### Publishing a post (two turns, on purpose)

Claude can't publish in one step, and that's the point. `draft_post` changes nothing on LinkedIn. `publish_post` needs the `draft_id`, so Claude has to show you the preview first. The ghostwriter hands you the page. You sign it.

<img alt="Publishing a post, step by step: you ask for a draft, Claude shows you the exact preview, and only when you say publish does your Worker post to LinkedIn and return the link." src="assets/publishing.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
sequenceDiagram
    actor You
    participant C as Claude
    participant W as Your Worker
    participant KV as Cloudflare KV
    participant L as LinkedIn
    You->>C: "Draft a post about…"
    C->>W: draft_post(text, visibility)
    W->>KV: Save draft (expires in 24h)
    W-->>C: Preview + draft_id
    C-->>You: Shows exact preview
    You->>C: "Publish it"
    C->>W: publish_post(draft_id)
    W->>L: POST /rest/posts
    L-->>W: Post ID
    W->>KV: Save post record, delete draft
    W-->>C: Link to the live post
```

</details>

## Tools

LinkedIn tools:

| Tool | What it does | Changes LinkedIn? |
|---|---|---|
| `get_me` | Which account is connected and when the sign-in expires | No |
| `draft_post` | Prepares a post (text, link card, 1 image, 2–20 images, or a PDF carousel) and returns an exact preview and a `draft_id` | No |
| `publish_post` | Publishes a draft, only after you approve the preview | Yes |
| `schedule_post` | Schedules an approved draft for a set time; images and PDF are frozen as previewed | Later, at that time |
| `list_scheduled_posts` | Lists scheduled posts, soonest first, with any error | No |
| `reschedule_post` | Moves a scheduled post to a new time; text, images and PDF stay as approved | Later, at the new time |
| `cancel_scheduled_post` | Cancels a scheduled post and deletes what it stored | No |
| `create_pdf_upload_link` | One-time upload link (15 min) for a carousel PDF | No |
| `create_image_upload_link` | Upload link (15 min, up to 20 images) for post images, so they don't need a public URL | No |
| `edit_post` | Replaces a post's text in place (likes and comments kept) | Yes |
| `delete_post` | Deletes one of your posts | Yes |
| `list_my_posts` | Lists your posts: made through postline, plus imported history | No |
| `search_my_posts` | Full text of past posts and articles, filtered by words, so Claude can write in your voice | No |
| `create_import_link` | One-time upload link (15 min) for your LinkedIn data export | No |
| `delete_imported_history` | Removes imported history from postline | No |
| `comment_on_post` | Comments on a post as you | Yes |
| `react_to_post` | Like, celebrate, support, love, insightful or funny | Yes |
| `add_website_article` | Adds one of your LinkedIn articles to your public website feed | No |
| `remove_website_article` | Takes an article off your website feed | No |

Instagram tools (only when the deployment has an Instagram app set up; see [Instagram setup](#instagram-setup-optional)):

| Tool | What it does | Changes Instagram? |
|---|---|---|
| `ig_connect_account` | One-time link (15 min) to sign in to an Instagram Business or Creator account | No |
| `ig_list_accounts` | Connected accounts and how long each sign-in lasts | No |
| `ig_disconnect_account` | Removes postline's sign-in for one account | No |
| `ig_post_insights` | Read-only: views, reach, saves, shares, likes, comments, profile visits and follows for the account's recent posts (including ones posted in the app); for Reels, watch time and early skips; one line on views from followers and non-followers; reads with the peer research sign-in first, which carries the insights permission, and shows Meta's reason if it refuses | No |
| `ig_draft_story` | Prepares a one-photo story (JPEG, 9:16 fills the screen); no caption, and the API can't add link stickers, polls or music, so words go on the image; returns a preview and a `draft_id`, published or scheduled with the same tools as posts | No |
| `ig_draft_post` | Prepares a photo or 2–10 image carousel (JPEG) with caption, alt text and up to 3 Collab accounts; returns an exact preview, a caption check (hook length, hashtags, bait, links, alt text) and a `draft_id` | No |
| `ig_publish_post` | Publishes an approved draft now | Yes |
| `ig_schedule_post` | Schedules an approved draft; images and caption frozen as previewed | Later, at that time |
| `ig_list_scheduled` | Scheduled Instagram posts, soonest first | No |
| `ig_cancel_scheduled` | Cancels a scheduled post and deletes what it stored | No |
| `ig_list_posts` | Instagram posts made through postline, with links | No |
| `peer_research_connect` | One-time link (15 min) to sign in with Facebook for peer research (read-only) | No |
| `ig_peer_posts` | Another Business or Creator account's public numbers and recent posts: captions, hashtag tally, likes, comments, Reels views, engagement rate | No |

### Showing your posts on your own website (optional)

Turn on a public feed and your own website can show your latest LinkedIn articles and posts without copying them by hand. Set the optional secret `PUBLIC_FEED_MEMBER_ID` to your member ID (the one in `ALLOWED_MEMBER_IDS`) and redeploy. Your Worker then serves `GET /feed.json`:

```json
{ "updatedAt": "…", "articles": [{ "url", "title", "summary", "date", "label" }], "posts": [{ "url", "date", "excerpt", "kind" }] }
```

- **posts**: your newest 9 posts made through postline with **Public** visibility. A post joins the feed when it is published, so a scheduled post appears once it goes out (a rescheduled one at its new time). Connections-only posts are never included.
- **articles**: up to 6 LinkedIn articles, newest first: ones you add with `add_website_article`, ones a public postline post links to, and ones in your imported history.

LinkedIn's API can't publish or read articles, so an article you write in LinkedIn's editor reaches the feed when a postline post links to it, when you import your history, or when you ask Claude to add it. The feed is rebuilt when something changes and stored as one KV value, so serving it costs one KV read. It covers only that one member and holds nothing that isn't already public on LinkedIn. Leave the secret unset and `/feed.json` returns 404.

### Writing in your voice

A good ghostwriter reads your old work before writing anything new. LinkedIn's API won't return your past posts, but LinkedIn's data export will. Ask Claude to *"import my LinkedIn history"*; it gives you a one-time link. Upload the export ZIP there. Your feed posts (`Shares.csv`) and long-form articles (`Articles/`) are imported; empty drafts are skipped. From then on Claude can call `search_my_posts` to read how you actually write before drafting something new, and to avoid repeating a post you've already made.

<img alt="Writing in your voice, step by step: you drop LinkedIn's export ZIP on a one-time link, your browser parses it locally and sends the posts to your Worker, and Claude later searches them before drafting." src="assets/writing-in-your-voice.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
sequenceDiagram
    actor You
    participant C as Claude
    participant W as Your Worker
    participant B as Your browser
    You->>C: "Import my LinkedIn history"
    C->>W: create_import_link
    W-->>C: One-time link (15 min)
    You->>B: Open link, drop the export ZIP
    B->>B: Unzip + parse Shares.csv and Articles locally
    B->>W: POST parsed posts (JSON)
    W->>W: Check link, validate, save, burn link
    You->>C: "Draft a post about X in my style"
    C->>W: search_my_posts("X")
    W-->>C: Your past posts on X
```

</details>

The file is parsed in your browser, not on the server: a free-plan Worker gets about 10 ms of CPU per request, and parsing a large export takes longer. To get the export: LinkedIn → Settings & Privacy → Data privacy → **Get a copy of your data**. If **Posts** isn't offered on its own, choose **Download larger data archive** (up to 24 hours); **Articles** alone arrives within minutes.

Text is escaped for LinkedIn's formatting rules, so brackets, asterisks and underscores publish exactly as written, and `#hashtags` become real hashtags.

### Carousels (PDF document posts)

LinkedIn shows a PDF as a swipeable carousel, one slide per page. Ask Claude for *"a PDF upload link"*, open it, and choose the PDF (up to 20 MB). The page shows an `upload_id`; Claude passes it to `draft_post` as `document: { upload_id, title }`. A PDF at a public https URL works too: `document: { url, title }`.

The PDF is kept in your Worker's KV until the post is published or cancelled (at most 60 days). LinkedIn processes an uploaded PDF before a post can use it, so postline retries the post a few times (2, 4 and 8 seconds) if LinkedIn isn't ready yet.

### Scheduling

LinkedIn's API can only publish *now* (`lifecycleState` must be `PUBLISHED`), so scheduling happens in your Worker. Think of it as signing the letter today and dating it for Tuesday: you approve the exact post once, and your Worker sends it on time.

<img alt="Scheduling, step by step: you ask Claude to schedule a post, see the exact preview and the time, and say yes once; your Worker saves the post, its media and an encrypted token, and a cron trigger every 5 minutes publishes due posts to LinkedIn." src="assets/scheduling.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
sequenceDiagram
    actor You
    participant C as Claude
    participant W as Your Worker
    participant KV as Cloudflare KV
    participant L as LinkedIn
    You->>C: "Schedule this for Tuesday 8:30am"
    C->>W: draft_post(...)
    W-->>C: Preview + draft_id
    C-->>You: Shows exact preview and the time
    You->>C: "Yes, schedule it"
    C->>W: schedule_post(draft_id, publish_at)
    W->>KV: Save post, frozen images/PDF, encrypted token
    opt You change your mind about the time
        You->>C: "Move it to Thursday 8:30am"
        C->>W: reschedule_post(scheduled_id, publish_at)
        W->>KV: Update the time only
    end
    Note over W: Cron trigger, every 5 minutes
    W->>KV: List due posts
    W->>L: Upload media, POST /rest/posts
    W->>KV: Save post record, delete scheduled data
```

</details>

- **You approve at scheduling time.** Nobody confirms again when it publishes, so `schedule_post` shows the exact preview and Claude is told to schedule only after you approve both the post and the time. Images and the PDF are saved as they were previewed.
- **Times need a UTC offset** (`2026-11-17T08:30:00-05:00`), at least 10 minutes ahead and at most 90 days. Posts go out within 5 minutes of their time.
- **Sign-in expiry:** a post can only be scheduled up to the day before your LinkedIn sign-in expires (about 60 days). Reconnect to extend it.
- **Changing the time:** `reschedule_post` moves a scheduled post to a new time without drafting it again. Only the time changes, within the same limits as scheduling; a carousel must still publish within the 60 days its PDF is kept. A post that is due or being published can't be moved. If you reconnected since scheduling, the post takes the newer sign-in.
- **Failures:** temporary LinkedIn errors (429, 5xx) are retried on the next two runs; anything else marks the post `FAILED` with the reason, visible in `list_scheduled_posts`. Reschedule it to try again, or cancel it to clear it.
- **Your token:** a scheduled post carries an encrypted copy of your LinkedIn token (AES-256-GCM, key derived from `COOKIE_ENCRYPTION_KEY`), deleted with the post. See [SECURITY.md](SECURITY.md).
- **Free plan:** the cron runs 288 times a day and makes one KV list call each, inside the free plan's 1,000 lists a day.

### Instagram setup (optional)

The same Worker can publish to Instagram Business or Creator accounts you own, with the same rule: Claude drafts, you approve, then it posts.

How a post goes out: Instagram only takes images from a public address, so at publish time your Worker puts each JPEG at a random, unguessable address (`/ig-media/<random>.jpg`), Instagram downloads it, and the Worker deletes it straight after (it expires within an hour anyway). Carousels are one container per image plus a carousel container.

Limits that come from Instagram: JPEG only; 1 to 10 images (carousels are cropped to the first image's shape, 4:5 portrait fills the feed); caption up to 2,200 characters, 30 hashtags and 20 mentions; up to 3 Collab accounts, who must accept the invite (invites sent through the API don't always notify them, so tell them); about 100 API posts per account per 24 hours. Stories: one JPEG each, shown 24 hours; no caption, link sticker, poll or music through the API.

**Which sign-in your Meta app gets.** Meta apps created since 2026 only offer **unified login** (the Instagram use case shows "API setup with Instagram login is not available for newer apps"). Older apps may still offer **Instagram login**. postline supports both; set up the one your app shows.

**Unified login (newer apps).** One sign-in covers posting and peer research. It needs a business portfolio, not a Facebook Page.
1. Your Instagram account is a **Business** or **Creator** account (Instagram app → Settings → Account type).
2. At [developers.facebook.com](https://developers.facebook.com/apps) create an app (type **Business**) with the use case **Manage messaging & content on Instagram**, in your business portfolio.
3. Open the use case → **API setup with Unified login**. Add the redirect URL `https://postline-mcp.<your-subdomain>.workers.dev/facebook/callback` and save.
4. **Create new configuration**: system-user access token, never expires, Instagram account as the asset. Copy its **Configuration ID**.
5. Add the secrets `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` (App settings → Basic) and `FACEBOOK_LOGIN_CONFIG_ID` (the configuration ID), then redeploy.
6. Ask Claude to *connect my Instagram*; open the link, sign in with Facebook, choose your business portfolio and tick the Instagram account.

The token from this sign-in is a business system-user token: it works on `graph.facebook.com`, doesn't expire, and is removed in your business settings (Integrations) or Facebook's Business integrations. People with a role on the app can use it while the app is in development mode.

**Instagram login (older apps).** No Facebook Page or portfolio needed.
1. Add the **Instagram** product, choose **API setup with Instagram login**, and add the redirect URL `https://postline-mcp.<your-subdomain>.workers.dev/instagram/callback`.
2. Under *App roles → Roles*, add each Instagram account as an **Instagram tester**, and accept the invite in the Instagram app (Settings → Website permissions → Apps and websites → Tester invites).
3. Copy the **Instagram app ID** and **Instagram app secret** into `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` and redeploy. These sign-ins last 60 days; the Worker renews them once a day while they're valid. When these two secrets are set, they are used instead of unified login. Since v1.7.1 this sign-in also asks for `instagram_business_manage_insights`, so an account connected before then needs to reconnect once to read its numbers.

Without either set of secrets the Instagram tools just say Instagram isn't set up; nothing else changes.

### Peer research (optional)

To see what similar businesses post, `ig_peer_posts` reads another Instagram **Business or Creator** account's public profile numbers and recent posts (caption, hashtags, type, date, likes, comments, Reels views) through Instagram's official **Business Discovery**. It is read-only: nothing is posted, followed or liked, and nothing it reads is stored. Personal and age-gated accounts return nothing, and Instagram doesn't offer hashtag post counts.

With **unified login**, Meta refuses Business Discovery for the posting sign-in's system-user token (error code 10). Peer research then needs its own read-only sign-in with a *user* token: in the same Meta app, under **Facebook Login for Business → Configurations**, create a configuration with **User access token**, the permissions `instagram_basic`, `pages_show_list`, `pages_read_engagement` and `business_management`, and your Page and Instagram account as assets. Put its ID in the secret `FACEBOOK_RESEARCH_CONFIG_ID`, redeploy, and ask Claude to *connect peer research* (needs a Facebook Page linked to the Instagram account).

With **Instagram login** (older apps), peer research has its own Facebook sign-in with classic permissions:
1. Make a Facebook Page and link your Instagram account to it (Page settings → Linked accounts → Instagram).
2. In the Meta app, add **Facebook Login for Business**; under its settings add the redirect URL `https://postline-mcp.<your-subdomain>.workers.dev/facebook/callback`.
3. Copy the app's **App ID** and **App secret** (App settings → Basic) into `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` and redeploy.
4. Ask Claude to *connect peer research*; open the link, sign in with the Facebook account that manages the Page, choose the Page and allow access. It asks for `instagram_basic`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement` and `business_management`.

## Deploy your own (free)

You need:
- A free **Cloudflare** account.
- A **LinkedIn developer app** with **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** added (see [Phase 0 results](docs/phase-0-results.md)).
- A **GitHub** fork of this repo (Option A) or Node 20+ on your machine (Option B).

Your Worker's address will be `https://postline-mcp.<your-subdomain>.workers.dev`. Find your subdomain in the Cloudflare dashboard under **Workers & Pages** (if you've never opened that page, opening it once creates the subdomain).

### Option A — GitHub Actions (recommended)

Every push runs the checks. Pushes to `main` deploy automatically. Nothing needs installing on your machine, and you never run `wrangler login`.

<img alt="Deploy pipeline: every git push runs the check job; pushes to main then run the deploy job with your GitHub secrets and update the live Worker, while other branches and pull requests get the checks only." src="assets/deploy.svg" width="100%">

<details>
<summary>Diagram as text</summary>

```mermaid
flowchart LR
    push["git push"] --> check["Check job<br/><i>type-check · tests · build</i>"]
    check -->|main branch| deploy["Deploy job<br/><i>scripts/deploy.mjs</i>"]
    secrets[("GitHub secrets")] -.-> deploy
    deploy --> live(["Live Worker<br/>workers.dev"])
    check -->|other branches, PRs| stop(["Checks only"])
```

</details>

1. **Cloudflare API token.** Go to dash.cloudflare.com → My Profile → **API Tokens** → Create Token → **Edit Cloudflare Workers** template → choose your account → Create. Also copy your **Account ID** from the Workers & Pages page.
2. **LinkedIn redirect URL.** In your LinkedIn app → **Auth** → *Authorized redirect URLs*, add `https://postline-mcp.<your-subdomain>.workers.dev/callback`.
3. **GitHub settings.** In your fork → **Settings → Secrets and variables → Actions**:

   | Type | Name | Value |
   |---|---|---|
   | Variable | `MCP_RESOURCE` | `https://postline-mcp.<your-subdomain>.workers.dev/mcp` |
   | Secret | `CLOUDFLARE_API_TOKEN` | token from step 1 |
   | Secret | `CLOUDFLARE_ACCOUNT_ID` | account ID from step 1 |
   | Secret | `LINKEDIN_CLIENT_ID` | LinkedIn app → Auth tab |
   | Secret | `LINKEDIN_CLIENT_SECRET` | LinkedIn app → Auth tab |
   | Secret | `COOKIE_ENCRYPTION_KEY` | any long random string, e.g. `openssl rand -hex 32` |
   | Secret | `ALLOWED_MEMBER_IDS` | added in step 5 |
   | Secret | `PUBLIC_FEED_MEMBER_ID` | optional: turns on the public website feed for that member |
   | Secret | `INSTAGRAM_APP_ID` | optional: Meta app → Instagram → API setup with Instagram login |
   | Secret | `INSTAGRAM_APP_SECRET` | optional: same page |
   | Secret | `FACEBOOK_APP_ID` | optional: Meta app → App settings → Basic (unified login, peer research) |
   | Secret | `FACEBOOK_APP_SECRET` | optional: same page |
   | Secret | `FACEBOOK_LOGIN_CONFIG_ID` | optional: the Configuration ID under API setup with Unified login (Instagram on newer Meta apps) |
   | Secret | `FACEBOOK_RESEARCH_CONFIG_ID` | optional: a user-token configuration for peer research on newer Meta apps |

   Deploys only run once `MCP_RESOURCE` is set, so forks never deploy by accident.
4. **Deploy.** Actions tab → **CI** → *Run workflow* (or push to `main`).
5. **Connect Claude and allow yourself.**
   1. In Claude, go to Settings → Connectors → **Add custom connector** and paste your `/mcp` URL.
   2. The first sign-in stops on a **"Not allowed"** page showing your LinkedIn member ID. This is expected.
   3. Add that ID as the `ALLOWED_MEMBER_IDS` secret, re-run the workflow, and connect again.

### Option B — From your machine

```bash
git clone https://github.com/arooj1/postline-mcp && cd postline-mcp
npm install
export CLOUDFLARE_API_TOKEN=…  CLOUDFLARE_ACCOUNT_ID=…        # or: npx wrangler login
export MCP_RESOURCE=https://postline-mcp.<your-subdomain>.workers.dev/mcp
export LINKEDIN_CLIENT_ID=…  LINKEDIN_CLIENT_SECRET=…  COOKIE_ENCRYPTION_KEY=$(openssl rand -hex 32)
export ALLOWED_MEMBER_IDS=…                                    # after the first sign-in shows it
node scripts/deploy.mjs
```

Then add the `/callback` URL in LinkedIn and connect Claude as in Option A, steps 2 and 5.

> **Safari users:** `npx wrangler login` can fail because Safari's HTTPS-Only mode blocks the `http://localhost` hand-off. Use an API token (above) instead.

LinkedIn sign-ins last about 60 days. When yours expires, Claude asks you to reconnect.

## Develop

```bash
cp .env.example .dev.vars   # then set LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, COOKIE_ENCRYPTION_KEY
npm run dev                 # http://localhost:8788 (add http://localhost:8788/callback to your LinkedIn app)
npm run check               # type-check + unit tests (CI runs the same)
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code fits together and how to debug it.

`spike/linkedin-spike.mjs` is the standalone script used to verify the API (see [Phase 0 results](docs/phase-0-results.md)).

## Roadmap

- [x] **Phase 0** — Verify publish / edit / delete against the live API — all passed
- [x] **Phase 1** — Core tools with draft → confirm flow, per-user storage, 35 unit tests
- [x] **Phase 2** — Remote MCP connector on Cloudflare Workers with LinkedIn OAuth and owner allowlist
- [x] **Live deployment** — Connected in Claude; text publish, edit, delete and listing verified live (Nov 14, 2026)
- [x] **Remaining live checks** — link card, image, comment and reaction verified (Nov 14, 2026)
- [x] **CI/CD** — GitHub Actions: checks on every push, automatic deploy from `main`
- [x] **Phase 3** — Import history from LinkedIn's data export, `search_my_posts` for writing in your voice
- [ ] **v1.0 release** — after a live import of a real export
- [x] **v1.1** — carousels (PDF), multi-image posts, scheduling (built and unit-tested)
- [x] **v1.1 live checks** — document post, multi-image post, a scheduled post published by the cron, and a cancelled one — all verified live (Nov 14, 2026)
- [x] **v1.2** — upload post images from your computer through an upload link (Nov 15, 2026)
- [x] **v1.3** — public website feed (`/feed.json`) with `add_website_article` and `remove_website_article`, so your own site can show your public posts and articles; live since Nov 28, 2026
- [x] **v1.4** — `reschedule_post`: move a scheduled post to a new time without drafting it again (built and unit-tested, Dec 2, 2026)
- [ ] **v1.4 live check** — reschedule a real scheduled post and see it publish at the new time
- [x] **v1.5** — optional Instagram publishing (photo and carousel posts with alt text, Collab invites and a caption check, now or scheduled) and peer research (read other Business accounts' public posts) (built and unit-tested, Dec 15, 2026)
- [x] **v1.5.1** — Instagram through Meta's unified login, for Meta apps created since 2026; sign-in verified live (Dec 15, 2026)
- [x] **v1.5.2** — peer research on newer Meta apps through its own user-token sign-in (Dec 15, 2026)
- [x] **v1.6** — Instagram photo stories, now or scheduled (Dec 15, 2026)
- [x] **v1.7** — Instagram post insights: views, reach, saves, shares and more; verified live (Dec 16, 2026)
- [x] **v1.8** — Reel numbers: watch time, early skips, and how many views come from people who don't follow yet (Dec 2026; awaiting first live read)
- [x] **Instagram live check** — a carousel scheduled through Claude published on time (Dec 16, 2026)
- [ ] **Instagram story live check** — publish or schedule a photo story

## What's next?

LinkedIn ✅ Instagram ✅ … and then? 🤔

A few doors are open: Instagram Reels, more of the conversation (comments), and another platform entirely. Which one would make your week easier? [Open an issue](https://github.com/arooj1/postline-mcp/issues/new?title=Next%20platform%3A%20) and say so. The rule stays the same for whatever comes next: official APIs only, and nothing goes out without your yes.

## License

Contributions welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [changelog](CHANGELOG.md).

[MIT](LICENSE) © 2026 Arooj Qureshi
