/**
 * Instagram tools: connect an Instagram professional account, draft an image or carousel post,
 * publish it after the user's OK, or schedule it. Same rules as LinkedIn: nothing publishes
 * without an approved draft, and Claude never sees the Instagram token.
 */

import { z } from "zod";
import {
	captionCounts,
	cleanUsername,
	FB_GRAPH_HOST,
	IG_GRAPH,
	igRefresh,
	InstagramClient,
	InstagramError,
	MAX_ALT_TEXT,
	MAX_CAPTION_LENGTH,
	MAX_CAROUSEL_ITEMS,
	MAX_COLLABORATORS,
	MAX_HASHTAGS,
	MAX_MENTIONS,
} from "./instagram";
import {
	createIgConnectTicket,
	deletePublicMedia,
	IgStore,
	putPublicMedia,
	type IgAccount,
	type IgDraft,
	type IgScheduledPost,
} from "./ig-store";
import { auditCaption, formatAudit } from "./ig-audit";
import { DEFAULT_FB_VERSION, NO_EXPIRY } from "./facebook";
import { readResearchLink } from "./ig-store";
import { Store, type ImageSource, type ScheduleMeta } from "./store";
import { downloadImage, MAX_PUBLISH_ATTEMPTS, MAX_SCHEDULE_AHEAD_MS, MIN_SCHEDULE_LEAD_MS, parsePublishAt } from "./tools";

export interface IgContext {
	memberId: string;
	kv: KVNamespace;
	/** Public origin of this Worker; Instagram downloads images from it. */
	origin: string;
	/** COOKIE_ENCRYPTION_KEY. */
	secret: string;
	/** True when either sign-in is set up (Instagram Login, or unified login). */
	configured: boolean;
	/** True when unified login (FACEBOOK_APP_ID, FACEBOOK_APP_SECRET, FACEBOOK_LOGIN_CONFIG_ID) is the sign-in in use. */
	unified?: boolean;
	version?: string;
	/** Graph API version for accounts connected through unified login. */
	fbVersion?: string;
	fetchImpl?: typeof fetch;
	now?: () => Date;
	sleep?: (ms: number) => Promise<void>;
}

/** Tokens closer than this to expiry are renewed before use. */
export const IG_REFRESH_WINDOW_MS = 20 * 86_400_000;
/** Instagram suggests checking a container's status about once a minute for up to 5 minutes; images are usually ready in seconds. */
const STATUS_TRIES = 6;
const STATUS_WAIT_MS = 2_000;
const STALE_CLAIM_MS = 15 * 60_000;

const typeLabel = (p: { kind?: IgDraft["kind"]; images: unknown[] }) =>
	p.kind === "story" ? "story (photo)" : p.images.length === 1 ? "photo" : `carousel of ${p.images.length}`;
const nowMs = (c: Pick<IgContext, "now">) => (c.now ?? (() => new Date()))().getTime();
const dateOnly = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const neverExpires = (a: Pick<IgAccount, "tokenExpiresAt">) => a.tokenExpiresAt >= NO_EXPIRY;
const formatWhen = (iso: string) => `${iso.replace("T", " ").slice(0, 16)} UTC`;

function requireConfigured(c: IgContext): void {
	if (!c.configured) {
		throw new Error(
			"Instagram isn't set up on this postline deployment. The owner adds FACEBOOK_APP_ID, FACEBOOK_APP_SECRET and FACEBOOK_LOGIN_CONFIG_ID (a Meta app's unified login), or INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET (older Meta apps), as secrets and redeploys. See the README, \"Instagram\".",
		);
	}
}

const store = (c: IgContext) => new IgStore(c.kv, c.memberId, c.secret);

// ---------- Schemas ----------

const igImage = z.object({
	upload_id: z.string().uuid().optional().describe("The upload_id of a JPEG the user uploaded through create_image_upload_link."),
	url: z.string().url().optional().describe("Or: a public https URL of a JPEG, up to 8 MB."),
	alt_text: z.string().min(1).max(MAX_ALT_TEXT).describe("Describes the picture for screen readers; Instagram search also reads it. Must match what is in the picture."),
});

const accountField = z.string().max(60).optional().describe("Which connected Instagram account, as @username. Can be left out when only one is connected.");

export const igSchemas = {
	ig_connect_account: z.object({}),
	ig_list_accounts: z.object({}),
	ig_disconnect_account: z.object({ account: z.string().min(1).max(60).describe("The @username to disconnect.") }),
	ig_draft_post: z.object({
		account: accountField,
		caption: z.string().min(1).max(MAX_CAPTION_LENGTH).describe(`The caption exactly as it should appear, up to ${MAX_CAPTION_LENGTH} characters, at most ${MAX_HASHTAGS} #hashtags and ${MAX_MENTIONS} @mentions. The first ~125 characters show before "more".`),
		images: z
			.array(igImage)
			.min(1)
			.max(MAX_CAROUSEL_ITEMS)
			.describe(`1 image for a photo post, or 2–${MAX_CAROUSEL_ITEMS} for a carousel, in this order. JPEG only. Instagram crops carousel images to the first image's shape; 4:5 portrait (1080 × 1350) fills the feed.`),
		collaborators: z
			.array(z.string().min(1).max(60))
			.max(MAX_COLLABORATORS)
			.default([])
			.describe(`Up to ${MAX_COLLABORATORS} accounts invited as Collab co-authors (@username). Each must accept the invite before the post shows on their profile.`),
	}),
	ig_draft_story: z.object({
		account: accountField,
		image: z
			.object({
				upload_id: z.string().uuid().optional().describe("The upload_id of a JPEG the user uploaded through create_image_upload_link."),
				url: z.string().url().optional().describe("Or: a public https URL of a JPEG, up to 8 MB."),
			})
			.describe("One JPEG. 9:16 portrait (1080 × 1920) fills the screen; other shapes get bars."),
		note: z.string().max(300).optional().describe("Optional: what the story is for, shown only in the preview (stories have no caption)."),
	}),
	ig_publish_post: z.object({ draft_id: z.string().uuid().describe("The draft_id from ig_draft_post, after the user approved the preview.") }),
	ig_schedule_post: z.object({
		draft_id: z.string().uuid().describe("The draft_id from ig_draft_post, after the user approved the preview and the time."),
		publish_at: z.string().describe("When to publish: ISO 8601 with a UTC offset, e.g. 2026-12-18T19:30:00+05:00. 10 minutes to 90 days ahead."),
	}),
	ig_list_scheduled: z.object({}),
	ig_cancel_scheduled: z.object({ scheduled_id: z.string().uuid() }),
	ig_list_posts: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
	ig_post_insights: z.object({
		account: accountField,
		limit: z.number().int().min(1).max(25).default(10).describe("How many recent posts, newest first (1–25)."),
	}),
};

type In<K extends keyof typeof igSchemas> = z.infer<(typeof igSchemas)[K]>;

// ---------- Helpers ----------

function checkJpeg(bytes: ArrayBuffer): void {
	const b = new Uint8Array(bytes.slice(0, 3));
	if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) {
		throw new Error("Instagram accepts JPEG images only. Save the picture as .jpg and upload it again.");
	}
}

async function loadImage(c: IgContext, img: ImageSource): Promise<ArrayBuffer> {
	if (img.uploadId) {
		const found = await new Store(c.kv, c.memberId).getUploadedImage(img.uploadId);
		if (!found) throw new Error("An uploaded image has expired or was already used. Create a new image upload link and draft again.");
		checkJpeg(found.bytes);
		return found.bytes;
	}
	const { bytes } = await downloadImage(img.url!, c.fetchImpl);
	checkJpeg(bytes);
	return bytes;
}

/** Returns a usable token, renewing it first when it is close to expiry. */
export async function accountToken(c: Pick<IgContext, "kv" | "memberId" | "secret" | "fetchImpl" | "now">, account: IgAccount): Promise<string> {
	const s = new IgStore(c.kv, c.memberId, c.secret);
	const now = nowMs(c);
	if (now >= account.tokenExpiresAt) {
		throw new Error(`The Instagram sign-in for @${account.username} expired on ${dateOnly(account.tokenExpiresAt)}. Reconnect it with ig_connect_account.`);
	}
	const token = await s.token(account);
	// Unified-login tokens can't be renewed this way; a system-user token doesn't expire.
	if ((account.host ?? "instagram") !== "instagram") return token;
	if (account.tokenExpiresAt - now < IG_REFRESH_WINDOW_MS && now - account.tokenIssuedAt >= 86_400_000) {
		try {
			const fresh = await igRefresh(token, c.fetchImpl, now);
			await s.saveAccount({ ...account, accessToken: fresh.accessToken, expiresAt: fresh.expiresAt, issuedAt: now });
			return fresh.accessToken;
		} catch {
			// The old token still works until it expires; renewal is tried again next time.
		}
	}
	return token;
}

/** Creates the containers, waits until Instagram has them, publishes, and returns the media ID and link. */
export async function publishImages(
	c: Pick<IgContext, "kv" | "origin" | "version" | "fbVersion" | "fetchImpl" | "sleep">,
	token: string,
	igUserId: string,
	post: { caption: string; collaborators: string[]; images: Array<{ bytes: ArrayBuffer; altText: string }>; kind?: IgDraft["kind"] },
	host: IgAccount["host"] = "instagram",
): Promise<{ mediaId: string; url?: string }> {
	const ig =
		host === "facebook"
			? new InstagramClient(token, c.fbVersion ?? DEFAULT_FB_VERSION, c.fetchImpl, FB_GRAPH_HOST)
			: new InstagramClient(token, c.version, c.fetchImpl, IG_GRAPH);
	const sleep = c.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const published: string[] = [];
	try {
		const urls: string[] = [];
		for (const img of post.images) {
			const t = await putPublicMedia(c.kv, img.bytes);
			published.push(t);
			urls.push(`${c.origin}/ig-media/${t}.jpg`);
		}
		let container: string;
		if (post.kind === "story") {
			container = await ig.createStoryContainer(igUserId, { imageUrl: urls[0] });
		} else if (post.images.length === 1) {
			container = await ig.createImageContainer(igUserId, {
				imageUrl: urls[0],
				altText: post.images[0].altText,
				caption: post.caption,
				collaborators: post.collaborators,
			});
		} else {
			const children: string[] = [];
			for (const [n, url] of urls.entries()) {
				children.push(await ig.createImageContainer(igUserId, { imageUrl: url, altText: post.images[n].altText, carouselItem: true }));
			}
			container = await ig.createCarouselContainer(igUserId, { children, caption: post.caption, collaborators: post.collaborators });
		}
		let status = "IN_PROGRESS";
		for (let i = 0; i < STATUS_TRIES; i++) {
			status = await ig.containerStatus(container);
			if (status === "FINISHED" || status === "ERROR" || status === "EXPIRED") break;
			await sleep(STATUS_WAIT_MS);
		}
		if (status !== "FINISHED") throw new InstagramError(`Instagram didn't finish preparing the post (status ${status}). Nothing was posted. Try again in a few minutes.`, 503);
		const mediaId = await ig.publish(igUserId, container);
		return { mediaId, url: await ig.permalink(mediaId) };
	} finally {
		await deletePublicMedia(c.kv, published);
	}
}

async function describeImages(c: IgContext, d: Pick<IgDraft, "images">): Promise<string[]> {
	const s = new Store(c.kv, c.memberId);
	const lines: string[] = [];
	for (const [n, img] of d.images.entries()) {
		let label = img.url ?? "uploaded image";
		if (img.uploadId) {
			const meta = await s.getUploadedImageMeta(img.uploadId);
			label = meta ? `${meta.fileName} (uploaded)` : "uploaded image (missing or expired)";
		}
		lines.push(`  ${n + 1}. ${label}\n     alt text: "${img.altText}"`);
	}
	return lines;
}

// ---------- Handlers ----------

export async function igConnectAccount(c: IgContext): Promise<string> {
	requireConfigured(c);
	const token = await createIgConnectTicket(c.kv, c.memberId);
	if (c.unified) {
		return [
			`Instagram sign-in link (works once, expires in 15 minutes): ${c.origin}/instagram/connect/${token}`,
			"",
			"Give the user this link. It opens Meta's business sign-in: they sign in with Facebook, choose their business portfolio and tick the Instagram professional account(s) postline may post to (and the Page if offered), then allow it. The page then lists the connected accounts. The same sign-in also turns on peer research (ig_peer_posts).",
		].join("\n");
	}
	return [
		`Instagram sign-in link (works once, expires in 15 minutes): ${c.origin}/instagram/connect/${token}`,
		"",
		"Give the user this link. They open it, sign in to the Instagram professional (Business or Creator) account they want postline to post to, and allow it. The page then says which account is connected.",
		"Connect more accounts the same way; each post names its account.",
	].join("\n");
}

export async function igListAccounts(c: IgContext): Promise<string> {
	requireConfigured(c);
	const accounts = await store(c).listAccounts();
	if (accounts.length === 0) return "No Instagram account is connected yet. Use ig_connect_account.";
	return [
		`${accounts.length} Instagram account(s) connected:`,
		...accounts.map(
			(a) =>
				`- @${a.username}${a.accountType ? ` (${a.accountType.toLowerCase()})` : ""}: ${
					neverExpires(a)
						? "business sign-in, doesn't expire (until removed in Meta's business settings)"
						: a.host === "facebook"
							? `sign-in valid until ${dateOnly(a.tokenExpiresAt)}; reconnect before then`
							: `sign-in valid until ${dateOnly(a.tokenExpiresAt)} (renewed automatically while in use)`
				}`,
		),
	].join("\n");
}

export async function igDisconnectAccount(c: IgContext, input: In<"ig_disconnect_account">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const account = await s.resolveAccount(input.account);
	const waiting = (await s.listScheduled()).filter((p) => p.igUserId === account.igUserId);
	if (waiting.length) throw new Error(`@${account.username} has ${waiting.length} scheduled post(s). Cancel them first with ig_cancel_scheduled.`);
	await s.deleteAccount(account.igUserId);
	return account.host === "facebook"
		? `Disconnected @${account.username}. postline no longer holds its sign-in. To revoke it on Meta's side too: Facebook → Settings → Business integrations, or the business portfolio's settings → Integrations.`
		: `Disconnected @${account.username}. postline no longer holds its sign-in. To revoke it on Instagram too: Instagram app → Settings → Website permissions → Apps and websites.`;
}

export async function igDraftPost(c: IgContext, input: In<"ig_draft_post">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const account = await s.resolveAccount(input.account);
	const { hashtags, mentions } = captionCounts(input.caption);
	if (hashtags > MAX_HASHTAGS) throw new Error(`Instagram allows ${MAX_HASHTAGS} hashtags; this caption has ${hashtags}.`);
	if (mentions > MAX_MENTIONS) throw new Error(`Instagram allows ${MAX_MENTIONS} @mentions; this caption has ${mentions}.`);
	const images: ImageSource[] = input.images.map((img) => {
		if (!!img.upload_id === !!img.url) throw new Error("Each image needs either upload_id or url (not both).");
		if (img.url && !img.url.startsWith("https://")) throw new Error("Image URLs must start with https://.");
		return img.upload_id ? { uploadId: img.upload_id, altText: img.alt_text } : { url: img.url!, altText: img.alt_text };
	});
	// Check every image now, so a bad file is found before the user approves.
	for (const img of images) await loadImage(c, img);
	const collaborators = [...new Set(input.collaborators.map(cleanUsername))].filter((u) => u !== account.username.toLowerCase());

	const draft = await s.saveDraft({ igUserId: account.igUserId, username: account.username, caption: input.caption, images, collaborators });
	const fold = input.caption.length > 125 ? `${input.caption.slice(0, 125)}…` : input.caption;
	return [
		"DRAFT — not on Instagram yet.",
		`draft_id: ${draft.id}`,
		`Account: @${account.username}`,
		`Type: ${images.length === 1 ? "photo" : `carousel of ${images.length} images`}`,
		`Collab invites: ${collaborators.length ? collaborators.map((u) => "@" + u).join(", ") + " (each must accept)" : "none"}`,
		`Caption: ${input.caption.length} characters · ${hashtags} hashtag(s) · ${mentions} mention(s)`,
		"Images, in order:",
		...(await describeImages(c, draft)),
		"",
		"----- shown before \"more\" -----",
		fold,
		"----- full caption -----",
		input.caption,
		"------------------------",
		"",
		...formatAudit(auditCaption({ caption: input.caption, altTexts: images.map((i) => i.altText) })),
		"",
		"Show this preview, including the caption check, to the user. Publish only after their explicit OK, with ig_publish_post (now) or ig_schedule_post (later). Drafts last 24 hours.",
	].join("\n");
}

export async function igDraftStory(c: IgContext, input: In<"ig_draft_story">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const account = await s.resolveAccount(input.account);
	const img = input.image;
	if (!!img.upload_id === !!img.url) throw new Error("The story image needs either upload_id or url (not both).");
	if (img.url && !img.url.startsWith("https://")) throw new Error("Image URLs must start with https://.");
	// Stories carry no alt text through the API; the note is kept in its place for the preview only.
	const note = input.note?.trim() || "story";
	const images: ImageSource[] = [img.upload_id ? { uploadId: img.upload_id, altText: note } : { url: img.url!, altText: note }];
	await loadImage(c, images[0]);
	const draft = await s.saveDraft({ kind: "story", igUserId: account.igUserId, username: account.username, caption: "", images, collaborators: [] });
	return [
		"DRAFT STORY — not on Instagram yet.",
		`draft_id: ${draft.id}`,
		`Account: @${account.username}`,
		"Type: photo story (shows for 24 hours; no caption)",
		...(await describeImages(c, draft)).map((l) => l.replace("alt text", "note")),
		"",
		"What the API can't add: link stickers, polls, music, mentions or text stickers. Put any words on the image itself. A story that needs a tappable link (a shop) is better posted from the phone with a link sticker.",
		"",
		"Show this preview to the user. Publish only after their explicit OK, with ig_publish_post (now) or ig_schedule_post (later). Drafts last 24 hours.",
	].join("\n");
}

export async function igPublishPost(c: IgContext, input: In<"ig_publish_post">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const draft = await s.getDraft(input.draft_id);
	if (!draft) throw new Error("That draft wasn't found. It may have expired (24 hours) or already been published or scheduled. Draft it again.");
	const account = await s.getAccount(draft.igUserId);
	if (!account) throw new Error(`@${draft.username} is no longer connected. Reconnect it with ig_connect_account.`);
	const token = await accountToken(c, account);
	const images = [];
	for (const img of draft.images) images.push({ bytes: await loadImage(c, img), altText: img.altText });

	const { mediaId, url } = await publishImages(c, token, account.igUserId, { caption: draft.caption, collaborators: draft.collaborators, images, kind: draft.kind }, account.host);
	await s.deleteDraft(draft.id);
	await deleteUploads(c, draft);
	await s.savePost({
		mediaId,
		kind: draft.kind,
		igUserId: account.igUserId,
		username: account.username,
		url,
		caption: draft.caption,
		imageCount: draft.images.length,
		collaborators: draft.collaborators,
		createdAt: new Date(nowMs(c)).toISOString(),
	});
	return [
		`PUBLISHED on Instagram as @${account.username}${draft.kind === "story" ? " (story, visible for 24 hours)" : ""}.`,
		url ? `Link: ${url}` : `Media ID: ${mediaId}`,
		draft.collaborators.length ? `Collab invites sent to ${draft.collaborators.map((u) => "@" + u).join(", ")}; they show on the post once accepted (ask them to check their activity, since invites sent this way don't always notify).` : "",
	]
		.filter(Boolean)
		.join("\n");
}

async function deleteUploads(c: IgContext, d: Pick<IgDraft, "images">): Promise<void> {
	const s = new Store(c.kv, c.memberId);
	await Promise.all(d.images.map((i) => (i.uploadId ? s.deleteUploadedImage(i.uploadId) : Promise.resolve())));
}

export async function igSchedulePost(c: IgContext, input: In<"ig_schedule_post">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const draft = await s.getDraft(input.draft_id);
	if (!draft) throw new Error("That draft wasn't found. It may have expired (24 hours) or already been published or scheduled. Draft it again.");
	const account = await s.getAccount(draft.igUserId);
	if (!account) throw new Error(`@${draft.username} is no longer connected. Reconnect it with ig_connect_account.`);

	const now = nowMs(c);
	const when = parsePublishAt(input.publish_at);
	if (when.getTime() < now + MIN_SCHEDULE_LEAD_MS) throw new Error("Schedule at least 10 minutes ahead. To post now, use ig_publish_post.");
	if (when.getTime() > now + MAX_SCHEDULE_AHEAD_MS) throw new Error("Posts can be scheduled up to 90 days ahead.");
	// Checks the sign-in still works now. Later than its expiry is fine: the daily run renews it
	// (Instagram tokens last 60 days and can be renewed while valid); a post fails with a clear
	// message only if renewal has stopped working by then.
	await accountToken(c, account);

	const id = crypto.randomUUID();
	const images: IgScheduledPost["images"] = [];
	try {
		for (const [n, img] of draft.images.entries()) {
			await s.saveMedia(id, n, await loadImage(c, img));
			images.push({ altText: img.altText });
		}
	} catch (err) {
		await s.deleteScheduled({ id, images });
		throw err;
	}
	const post: IgScheduledPost = {
		id,
		kind: draft.kind,
		memberId: c.memberId,
		igUserId: account.igUserId,
		username: account.username,
		publishAt: when.toISOString(),
		status: "scheduled",
		attempts: 0,
		caption: draft.caption,
		collaborators: draft.collaborators,
		images,
		createdAt: new Date(now).toISOString(),
	};
	await s.saveScheduled(post);
	await s.deleteDraft(draft.id);
	await deleteUploads(c, draft);
	return [
		"SCHEDULED for Instagram — not posted yet.",
		`scheduled_id: ${id}`,
		`Account: @${post.username}`,
		`Publishes at: ${formatWhen(post.publishAt)} (you asked for ${input.publish_at.trim()}); postline checks every 5 minutes.`,
		`Type: ${images.length === 1 ? "photo" : `carousel of ${images.length} images`}`,
		`Starts: ${post.caption.replace(/\s+/g, " ").slice(0, 125)}`,
		"",
		"Images and caption are saved exactly as approved. To change anything, ig_cancel_scheduled and draft again.",
	].join("\n");
}

export async function igListScheduled(c: IgContext): Promise<string> {
	requireConfigured(c);
	const posts = await store(c).listScheduled();
	if (posts.length === 0) return "No Instagram posts are scheduled.";
	return [
		`${posts.length} scheduled Instagram post(s), soonest first.`,
		...posts.map((p, i) => {
			const status = p.status === "failed" ? `FAILED: ${p.lastError ?? "unknown error"}` : p.status === "publishing" ? "publishing now" : "scheduled";
			return [
				`${i + 1}. ${formatWhen(p.publishAt)} — ${status} — @${p.username}`,
				`   scheduled_id: ${p.id}`,
				`   ${typeLabel(p)} · ${p.caption.replace(/\s+/g, " ").slice(0, 120)}`,
			].join("\n");
		}),
	].join("\n");
}

export async function igCancelScheduled(c: IgContext, input: In<"ig_cancel_scheduled">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const post = await s.getScheduled(input.scheduled_id);
	if (!post) throw new Error("No scheduled Instagram post with that ID. It may already have been published or cancelled; check ig_list_posts.");
	if (post.status === "publishing") throw new Error("That post is being published right now.");
	await s.deleteScheduled(post);
	return `Cancelled the Instagram post scheduled for ${formatWhen(post.publishAt)} on @${post.username}. Nothing was posted, and its saved images were deleted.`;
}

export async function igListPosts(c: IgContext, input: In<"ig_list_posts">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const posts = await s.listPosts(input.limit);
	if (posts.length === 0) return "No Instagram posts made through postline yet.";
	const full = await Promise.all(posts.map((p) => s.getPost(p.mediaId)));
	return [
		`${posts.length} Instagram post(s) made through postline, newest first:`,
		...full.filter(Boolean).map((p, i) => `${i + 1}. ${p!.createdAt.slice(0, 16).replace("T", " ")} UTC · @${p!.username} · ${p!.url ?? p!.mediaId}\n   ${p!.caption.replace(/\s+/g, " ").slice(0, 140)}`),
	].join("\n");
}

// ---------- Insights (read-only) ----------

const INSIGHT_METRICS = ["views", "reach", "saved", "shares", "likes", "comments", "total_interactions", "profile_visits", "follows"];
/** Reels don't report profile visits or follows; they do report watch time and how many skipped in the first 3 seconds. */
const REEL_METRICS = ["views", "reach", "saved", "shares", "likes", "comments", "total_interactions", "ig_reels_avg_watch_time", "ig_reels_video_view_total_time", "reels_skip_rate"];
/** The account-level followers / non-followers line covers this many days (Instagram allows up to 30 per request). */
const ACCOUNT_WINDOW_DAYS = 28;

/**
 * Meta's reference doesn't state the unit of the Reel watch-time metrics; in practice they come in
 * milliseconds. A Reel can't average more than a few minutes, so a value above 600 is read as
 * milliseconds and anything smaller as seconds.
 */
export function watchSeconds(avg: number | undefined, total: number | undefined): { avg?: number; total?: number } {
	if (avg === undefined) return {};
	const ms = avg > 600;
	return { avg: ms ? avg / 1000 : avg, total: total === undefined ? undefined : ms ? total / 1000 : total };
}

function duration(seconds: number): string {
	if (seconds < 90) return `${seconds.toFixed(1)} s`;
	if (seconds < 5400) return `${(seconds / 60).toFixed(1)} min`;
	return `${(seconds / 3600).toFixed(1)} h`;
}

/**
 * Numbers for the account's recent posts (any post, including ones made in the app). Reading
 * insights needs instagram_manage_insights, which the peer research sign-in carries; the posting
 * sign-in is tried as a fallback.
 */
export async function igPostInsights(c: IgContext, input: In<"ig_post_insights">): Promise<string> {
	requireConfigured(c);
	const s = store(c);
	const account = await s.resolveAccount(input.account);
	const token = await accountToken(c, account);
	const fbVersion = c.fbVersion ?? DEFAULT_FB_VERSION;
	const viaFacebook = account.host === "facebook";
	const client = (t: string) =>
		viaFacebook ? new InstagramClient(t, fbVersion, c.fetchImpl, FB_GRAPH_HOST) : new InstagramClient(t, c.version, c.fetchImpl, IG_GRAPH);
	const media = await client(token).recentMedia(account.igUserId, input.limit);
	if (media.length === 0) return `@${account.username} has no posts yet.`;

	const research = viaFacebook ? await readResearchLink(c.kv, c.memberId, c.secret) : null;
	const insightTokens = [
		...(research && research.igUserId === account.igUserId ? [research.pageToken, research.userToken] : []),
		token,
	];
	const lines: string[] = [];
	let refused = 0;
	const reasons = new Set<string>();
	for (const m of media) {
		let numbers: Record<string, number> | null = null;
		const isReel = m.media_product_type === "REELS";
		for (const t of insightTokens) {
			try {
				numbers = await client(t).mediaInsights(m.id, isReel ? REEL_METRICS : INSIGHT_METRICS);
				break;
			} catch (err) {
				// Keep Meta's reason (never the token) and try the next sign-in.
				reasons.add(err instanceof Error ? err.message : String(err));
			}
		}
		const kind = m.media_product_type === "REELS" ? "Reel" : m.media_type === "CAROUSEL_ALBUM" ? "carousel" : m.media_product_type === "STORY" ? "story" : "photo";
		const first = (m.caption ?? "").replace(/\s+/g, " ").slice(0, 70);
		const head = `- ${(m.timestamp ?? "").slice(0, 10)} · ${kind} · ${first}${first.length === 70 ? "…" : ""}${m.permalink ? `\n  ${m.permalink}` : ""}`;
		if (!numbers) {
			refused++;
			lines.push(`${head}\n  likes ${m.like_count ?? "?"} · comments ${m.comments_count ?? "?"} (insights refused for this post)`);
			continue;
		}
		const n = (k: string) => (numbers![k] === undefined ? "–" : String(numbers![k]));
		const reach = numbers.reach ?? 0;
		const keep = (numbers.saved ?? 0) + (numbers.shares ?? 0);
		const rate = reach > 0 ? ` · saves+shares per 100 reached ${((keep / reach) * 100).toFixed(1)}` : "";
		if (isReel) {
			const w = watchSeconds(numbers.ig_reels_avg_watch_time, numbers.ig_reels_video_view_total_time);
			const skip = numbers.reels_skip_rate;
			// Instagram may send the skip rate as a share (0–1) or a percentage (0–100).
			const skipText = skip === undefined ? "–" : `${(skip <= 1 ? skip * 100 : skip).toFixed(0)}%`;
			lines.push(
				`${head}\n  views ${n("views")} · reach ${n("reach")} · average watch ${w.avg === undefined ? "–" : duration(w.avg)} · total watch ${w.total === undefined ? "–" : duration(w.total)} · skipped in first 3 s ${skipText}\n  saves ${n("saved")} · shares ${n("shares")} · likes ${n("likes")} · comments ${n("comments")}${rate}`,
			);
			continue;
		}
		lines.push(
			`${head}\n  views ${n("views")} · reach ${n("reach")} · saves ${n("saved")} · shares ${n("shares")} · likes ${n("likes")} · comments ${n("comments")} · profile visits ${n("profile_visits")} · follows ${n("follows")}${rate}`,
		);
	}

	// Whole account: how many views came from people who don't follow yet. Left out if Instagram refuses.
	const until = Math.floor((c.now?.() ?? new Date()).getTime() / 1000);
	const since = until - ACCOUNT_WINDOW_DAYS * 86_400;
	let split: { followers: number; nonFollowers: number } | null = null;
	for (const t of insightTokens) {
		split = await client(t).accountViewsByFollowType(account.igUserId, since, until);
		if (split) break;
	}
	const splitTotal = split ? split.followers + split.nonFollowers : 0;
	const splitLine =
		split && splitTotal > 0
			? `Whole account, last ${ACCOUNT_WINDOW_DAYS} days: ${splitTotal} views, ${split.nonFollowers} (${((split.nonFollowers / splitTotal) * 100).toFixed(0)}%) from people who don't follow yet and ${split.followers} from followers.`
			: "";
	return [
		`Numbers for @${account.username}'s ${media.length} most recent post(s), newest first (read-only):`,
		...lines,
		"",
		splitLine,
		"Reach counts accounts that saw the post; views count every time it was shown. Instagram splits followers from non-followers for the whole account only, not per post. Average watch is how long people stayed on a Reel; compare it with the Reel's length. New posts take a day or two to settle.",
		refused
			? `Instagram refused insights for ${refused} post(s). Meta's reason: ${[...reasons].slice(0, 3).join(" | ") || "none given"}. For a business sign-in, the Facebook Login for Business configuration must include instagram_manage_insights; for Instagram Login, instagram_business_manage_insights.`
			: "",
	]
		.filter(Boolean)
		.join("\n");
}

// ---------- Cron ----------

export interface IgPublisherDeps {
	kv: KVNamespace;
	secret: string;
	origin: string;
	version?: string;
	fbVersion?: string;
	fetchImpl?: typeof fetch;
	now?: () => Date;
	sleep?: (ms: number) => Promise<void>;
}

/** Publishes due Instagram posts. Returns log lines (never tokens or captions). */
export async function publishDueInstagramPosts(deps: IgPublisherDeps): Promise<string[]> {
	const now = (deps.now ?? (() => new Date()))();
	const due: Array<{ memberId: string; id: string }> = [];
	let cursor: string | undefined;
	do {
		const page = await deps.kv.list<ScheduleMeta>({ prefix: "igsched:", cursor });
		for (const key of page.keys) {
			const meta = key.metadata;
			if (!meta || meta.status === "failed" || meta.publishAt > now.toISOString()) continue;
			const [, memberId, id] = key.name.split(":");
			due.push({ memberId, id });
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);

	const log: string[] = [];
	for (const { memberId, id } of due) {
		const s = new IgStore(deps.kv, memberId, deps.secret);
		const post = await s.getScheduled(id);
		if (!post) continue;
		if (post.status === "publishing" && post.claimedAt && now.getTime() - Date.parse(post.claimedAt) < STALE_CLAIM_MS) continue;
		post.status = "publishing";
		post.claimedAt = now.toISOString();
		post.attempts += 1;
		await s.saveScheduled(post);
		try {
			const account = await s.getAccount(post.igUserId);
			if (!account) throw new Error(`@${post.username} was disconnected before this post was due.`);
			const ctx = { kv: deps.kv, memberId, secret: deps.secret, fetchImpl: deps.fetchImpl, now: deps.now };
			const token = await accountToken(ctx, account);
			const images = [];
			for (const [n, img] of post.images.entries()) {
				const bytes = await s.getMedia(id, n);
				if (!bytes) throw new Error(`Image ${n + 1} of this post is missing from storage.`);
				images.push({ bytes, altText: img.altText });
			}
			const { mediaId, url } = await publishImages(deps, token, post.igUserId, { caption: post.caption, collaborators: post.collaborators, images, kind: post.kind }, account.host);
			await s.savePost({
				mediaId,
				kind: post.kind,
				igUserId: post.igUserId,
				username: post.username,
				url,
				caption: post.caption,
				imageCount: post.images.length,
				collaborators: post.collaborators,
				createdAt: now.toISOString(),
			});
			await s.deleteScheduled(post);
			log.push(`instagram published ${id} as ${mediaId}`);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			const transient = err instanceof InstagramError && (err.status === 429 || err.status >= 500);
			post.status = transient && post.attempts < MAX_PUBLISH_ATTEMPTS ? "scheduled" : "failed";
			post.lastError = message;
			post.claimedAt = undefined;
			await s.saveScheduled(post);
			log.push(`instagram ${post.status === "failed" ? "failed" : "will retry"} ${id}: ${message}`);
		}
	}
	return log;
}

/** Once a day: renews every Instagram sign-in that is getting close to expiry, so idle accounts don't lapse. */
export async function refreshInstagramTokens(deps: Pick<IgPublisherDeps, "kv" | "secret" | "fetchImpl" | "now">): Promise<string[]> {
	const log: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await deps.kv.list({ prefix: "igacct:", cursor });
		for (const key of page.keys) {
			const [, memberId] = key.name.split(":");
			const account = await deps.kv.get<IgAccount>(key.name, "json");
			if (!account) continue;
			const before = account.tokenExpiresAt;
			try {
				await accountToken({ kv: deps.kv, memberId, secret: deps.secret, fetchImpl: deps.fetchImpl, now: deps.now }, account);
				const after = (await deps.kv.get<IgAccount>(key.name, "json"))?.tokenExpiresAt ?? before;
				if (after !== before) log.push(`instagram renewed sign-in for ${account.igUserId}`);
			} catch (err) {
				log.push(`instagram sign-in for ${account.igUserId} not renewed: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return log;
}
