/**
 * The only file that publishes to Instagram. Two ways in, same publishing calls:
 * - Instagram Login (Business Login for Instagram), on graph.instagram.com. Only Meta apps made
 *   before Meta's 2026 change offer it.
 * - Unified login (Facebook Login for Business with a configuration), on graph.facebook.com.
 *   Newer Meta apps get only this; the sign-in itself is in src/facebook.ts.
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login
 *
 * Publishing is two steps on Instagram's side: create a media container from a public image
 * URL (Instagram downloads it), then publish the container. Carousels need one container per
 * image plus a carousel container. Only JPEG images are accepted.
 */

export const IG_AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
export const IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
export const IG_GRAPH = "https://graph.instagram.com";
export const IG_SCOPES = "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights";
export const DEFAULT_IG_VERSION = "v26.0";
export const FB_GRAPH_HOST = "https://graph.facebook.com";

/** Which Graph API host an account's token works on. */
export type IgHost = "instagram" | "facebook";

export const MAX_CAPTION_LENGTH = 2200;
export const MAX_HASHTAGS = 30;
export const MAX_MENTIONS = 20;
export const MAX_CAROUSEL_ITEMS = 10;
export const MAX_COLLABORATORS = 3;
export const MAX_ALT_TEXT = 1000;

export class InstagramError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

/** Turns an Instagram error response into a plain message. Never includes the token. */
export function describeIgFailure(status: number, body: unknown, action: string): string {
	const e = (body as { error?: { message?: string; code?: number; error_user_msg?: string } })?.error;
	const detail = e?.error_user_msg || e?.message;
	if (status === 401 || e?.code === 190) return `Instagram refused the sign-in while trying to ${action}. Reconnect the account with ig_connect_account.`;
	if (status === 429 || e?.code === 4 || e?.code === 9 || e?.code === 32) {
		return `Instagram's limit was reached while trying to ${action}. Wait and try again later (Instagram allows a limited number of posts per 24 hours).`;
	}
	if (e?.code === 10 || e?.code === 200) {
		return `Instagram says this app isn't allowed to ${action}${detail ? `: ${detail}` : ""}. Check that the account was added to the Meta app and granted the publishing permission.`;
	}
	return `Instagram couldn't ${action} (HTTP ${status})${detail ? `: ${detail}` : ""}.`;
}

/** Counts #hashtags and @mentions the way Instagram limits them. */
export function captionCounts(caption: string): { hashtags: number; mentions: number } {
	return {
		hashtags: (caption.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length,
		mentions: (caption.match(/(^|\s)@[A-Za-z0-9._]+/g) ?? []).length,
	};
}

/** Accepts "@name", "name" or a profile link and returns the bare username. */
export function cleanUsername(value: string): string {
	let v = value.trim();
	const m = v.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
	if (m) v = m[1];
	v = v.replace(/^@/, "");
	if (!/^[A-Za-z0-9._]{1,30}$/.test(v)) throw new Error(`"${value}" isn't an Instagram username.`);
	return v.toLowerCase();
}

export interface IgProfile {
	userId: string;
	username: string;
	accountType?: string;
}

export interface IgMediaItem {
	id: string;
	caption?: string;
	media_type?: string;
	media_product_type?: string;
	timestamp?: string;
	permalink?: string;
	like_count?: number;
	comments_count?: number;
}

export class InstagramClient {
	private readonly fetch: typeof fetch;

	constructor(
		private readonly token: string,
		private readonly version: string = DEFAULT_IG_VERSION,
		fetchImpl?: typeof fetch,
		private readonly graph: string = IG_GRAPH,
	) {
		this.fetch = fetchImpl ?? ((...a) => fetch(...a));
	}

	private url(path: string): string {
		return `${this.graph}/${this.version}/${path}`;
	}

	private async call<T>(method: "GET" | "POST", path: string, params: Record<string, string>, action: string): Promise<T> {
		const body = new URLSearchParams({ ...params, access_token: this.token });
		const res =
			method === "GET"
				? await this.fetch(`${this.url(path)}?${body}`)
				: await this.fetch(this.url(path), {
						method: "POST",
						headers: { "Content-Type": "application/x-www-form-urlencoded" },
						body: body.toString(),
					});
		const data = await res.json().catch(() => ({}));
		if (!res.ok || (data as { error?: unknown }).error) throw new InstagramError(describeIgFailure(res.status, data, action), res.status);
		return data as T;
	}

	async getMe(): Promise<IgProfile> {
		const d = await this.call<{ user_id?: string; id?: string; username: string; account_type?: string }>(
			"GET",
			"me",
			{ fields: "user_id,username,account_type" },
			"read the account",
		);
		return { userId: String(d.user_id ?? d.id), username: d.username, accountType: d.account_type };
	}

	/** One image: a feed post container, or a carousel item when carouselItem is true. */
	async createImageContainer(
		igUserId: string,
		input: { imageUrl: string; altText?: string; caption?: string; collaborators?: string[]; carouselItem?: boolean },
	): Promise<string> {
		const params: Record<string, string> = { image_url: input.imageUrl };
		if (input.altText) params.alt_text = input.altText;
		if (input.carouselItem) params.is_carousel_item = "true";
		else {
			if (input.caption) params.caption = input.caption;
			if (input.collaborators?.length) params.collaborators = JSON.stringify(input.collaborators);
		}
		const d = await this.call<{ id: string }>("POST", `${igUserId}/media`, params, "prepare the image");
		return d.id;
	}

	/** A photo story. Stories take no caption, alt text or collaborators through the API. */
	async createStoryContainer(igUserId: string, input: { imageUrl: string }): Promise<string> {
		const d = await this.call<{ id: string }>("POST", `${igUserId}/media`, { image_url: input.imageUrl, media_type: "STORIES" }, "prepare the story");
		return d.id;
	}

	async createCarouselContainer(igUserId: string, input: { children: string[]; caption?: string; collaborators?: string[] }): Promise<string> {
		const params: Record<string, string> = { media_type: "CAROUSEL", children: input.children.join(",") };
		if (input.caption) params.caption = input.caption;
		if (input.collaborators?.length) params.collaborators = JSON.stringify(input.collaborators);
		const d = await this.call<{ id: string }>("POST", `${igUserId}/media`, params, "prepare the carousel");
		return d.id;
	}

	async containerStatus(containerId: string): Promise<string> {
		const d = await this.call<{ status_code?: string }>("GET", containerId, { fields: "status_code" }, "check the upload");
		return d.status_code ?? "UNKNOWN";
	}

	async publish(igUserId: string, containerId: string): Promise<string> {
		const d = await this.call<{ id: string }>("POST", `${igUserId}/media_publish`, { creation_id: containerId }, "publish the post");
		return d.id;
	}

	/** The account's recent posts (any posted, not only through postline), newest first. */
	async recentMedia(igUserId: string, limit: number): Promise<IgMediaItem[]> {
		const d = await this.call<{ data?: IgMediaItem[] }>(
			"GET",
			`${igUserId}/media`,
			{ fields: "id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count", limit: String(limit) },
			"list your posts",
		);
		return d.data ?? [];
	}

	/**
	 * Insights for one post. Instagram refuses the whole request if one metric doesn't apply to the
	 * post type, so on a refusal each metric is asked for on its own and the ones it refuses are skipped.
	 */
	async mediaInsights(mediaId: string, metrics: string[]): Promise<Record<string, number>> {
		const read = (d: { data?: Array<{ name: string; values?: Array<{ value: number }>; total_value?: { value: number } }> }) => {
			const out: Record<string, number> = {};
			for (const m of d.data ?? []) {
				const v = m.total_value?.value ?? m.values?.[0]?.value;
				if (typeof v === "number") out[m.name] = v;
			}
			return out;
		};
		try {
			return read(await this.call("GET", `${mediaId}/insights`, { metric: metrics.join(",") }, "read the post's numbers"));
		} catch (err) {
			if (err instanceof InstagramError && (err.status === 401 || /sign-in/i.test(err.message))) throw err;
			const out: Record<string, number> = {};
			let anyOk = false;
			let last: unknown = err;
			for (const m of metrics) {
				try {
					Object.assign(out, read(await this.call("GET", `${mediaId}/insights`, { metric: m }, "read the post's numbers")));
					anyOk = true;
				} catch (e) {
					last = e;
				}
			}
			if (!anyOk) throw last;
			return out;
		}
	}

	/**
	 * Account-level views over a period, split into followers and non-followers (Instagram offers this
	 * split for the whole account only, never per post). Returns null if Instagram refuses or the
	 * answer has no split, so callers can leave the line out.
	 */
	async accountViewsByFollowType(igUserId: string, sinceSec: number, untilSec: number): Promise<{ followers: number; nonFollowers: number } | null> {
		try {
			const d = await this.call<{
				data?: Array<{ total_value?: { breakdowns?: Array<{ results?: Array<{ dimension_values?: string[]; value?: number }> }> } }>;
			}>(
				"GET",
				`${igUserId}/insights`,
				{ metric: "views", period: "day", metric_type: "total_value", breakdown: "follow_type", since: String(sinceSec), until: String(untilSec) },
				"read the account's views",
			);
			const results = d.data?.[0]?.total_value?.breakdowns?.[0]?.results ?? [];
			let followers = 0;
			let nonFollowers = 0;
			let seen = false;
			for (const r of results) {
				const key = (r.dimension_values?.[0] ?? "").toUpperCase();
				if (typeof r.value !== "number") continue;
				if (key === "FOLLOWER") {
					followers += r.value;
					seen = true;
				} else if (key === "NON_FOLLOWER") {
					nonFollowers += r.value;
					seen = true;
				}
			}
			return seen ? { followers, nonFollowers } : null;
		} catch {
			return null;
		}
	}

	async permalink(mediaId: string): Promise<string | undefined> {
		try {
			const d = await this.call<{ permalink?: string }>("GET", mediaId, { fields: "permalink" }, "read the post link");
			return d.permalink;
		} catch {
			return undefined;
		}
	}
}

// ---------- Sign-in (Business Login for Instagram) ----------

export interface IgAppCredentials {
	appId: string;
	appSecret: string;
}

export function igAuthorizeUrl(app: IgAppCredentials, redirectUri: string, state: string): string {
	const url = new URL(IG_AUTHORIZE_URL);
	url.searchParams.set("client_id", app.appId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", IG_SCOPES);
	url.searchParams.set("state", state);
	url.searchParams.set("enable_fb_login", "false");
	return url.href;
}

export interface IgToken {
	accessToken: string;
	/** Epoch milliseconds. */
	expiresAt: number;
}

/**
 * Swaps the sign-in code for a short-lived token, then for a long-lived (about 60 days) one.
 * Instagram appends "#_" to the code; it is removed here.
 */
export async function igExchangeCode(
	app: IgAppCredentials,
	code: string,
	redirectUri: string,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
	now = Date.now(),
): Promise<IgToken & { userId: string; permissions: string }> {
	const cleanCode = code.replace(/#_$/, "");
	const res = await fetchImpl(IG_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: app.appId,
			client_secret: app.appSecret,
			grant_type: "authorization_code",
			redirect_uri: redirectUri,
			code: cleanCode,
		}).toString(),
	});
	const short = (await res.json().catch(() => ({}))) as {
		data?: Array<{ access_token: string; user_id: string | number; permissions?: string }>;
		access_token?: string;
		user_id?: string | number;
		permissions?: string | string[];
	};
	const entry = short.data?.[0] ?? (short.access_token ? { access_token: short.access_token, user_id: short.user_id!, permissions: short.permissions } : undefined);
	if (!res.ok || !entry?.access_token) throw new InstagramError(describeIgFailure(res.status, short, "finish the Instagram sign-in"), res.status);

	const long = await igLongLived(app, entry.access_token, fetchImpl, now);
	const permissions = Array.isArray(entry.permissions) ? entry.permissions.join(",") : String(entry.permissions ?? "");
	return { ...long, userId: String(entry.user_id), permissions };
}

async function igTokenGet(url: URL, fetchImpl: typeof fetch, action: string, now: number): Promise<IgToken> {
	const res = await fetchImpl(url.href);
	const d = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
	if (!res.ok || !d.access_token) throw new InstagramError(describeIgFailure(res.status, d, action), res.status);
	return { accessToken: d.access_token, expiresAt: now + (d.expires_in ?? 60 * 86_400) * 1000 };
}

export async function igLongLived(app: IgAppCredentials, shortToken: string, fetchImpl: typeof fetch, now = Date.now()): Promise<IgToken> {
	const url = new URL(`${IG_GRAPH}/access_token`);
	url.searchParams.set("grant_type", "ig_exchange_token");
	url.searchParams.set("client_secret", app.appSecret);
	url.searchParams.set("access_token", shortToken);
	return igTokenGet(url, fetchImpl, "get a long-lived Instagram sign-in", now);
}

/** Works only for a long-lived token that is at least 24 hours old and not yet expired. */
export async function igRefresh(token: string, fetchImpl: typeof fetch = (...a) => fetch(...a), now = Date.now()): Promise<IgToken> {
	const url = new URL(`${IG_GRAPH}/refresh_access_token`);
	url.searchParams.set("grant_type", "ig_refresh_token");
	url.searchParams.set("access_token", token);
	return igTokenGet(url, fetchImpl, "renew the Instagram sign-in", now);
}
