/**
 * Facebook Login for Business, two ways:
 * - Unified login (newer Meta apps): a sign-in dialog with a configuration ID instead of scopes,
 *   which returns a Business Integration System User token for the Instagram accounts the user
 *   picked. postline both publishes (src/instagram.ts) and reads peers with it.
 * - Classic scopes (older apps): a user token, used only for peer research.
 * Business Discovery reads other Instagram Business and Creator accounts' public posts.
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/business-discovery
 */

import { InstagramError, describeIgFailure } from "./instagram";

export const FB_GRAPH = "https://graph.facebook.com";
export const DEFAULT_FB_VERSION = "v25.0";
export const FB_SCOPES = "instagram_basic,instagram_manage_insights,pages_show_list,pages_read_engagement,business_management";

export interface FbApp {
	appId: string;
	appSecret: string;
}

export function fbAuthorizeUrl(app: FbApp, redirectUri: string, state: string, version = DEFAULT_FB_VERSION): string {
	const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
	url.searchParams.set("client_id", app.appId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("state", state);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", FB_SCOPES);
	return url.href;
}

/** Unified login: the configuration made under the Instagram use case decides the permissions. */
export function unifiedAuthorizeUrl(app: FbApp, configId: string, redirectUri: string, state: string, version = DEFAULT_FB_VERSION): string {
	const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
	url.searchParams.set("client_id", app.appId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("state", state);
	url.searchParams.set("config_id", configId);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("override_default_response_type", "true");
	return url.href;
}

/** A token that never expires (system-user tokens) is stored with this expiry. */
export const NO_EXPIRY = Date.UTC(9999, 11, 31);

export interface TokenInfo {
	type: string;
	/** Epoch ms; NO_EXPIRY when Meta reports 0 (never). */
	expiresAt: number;
	scopes: string[];
	/** Account IDs each permission was granted for, when Meta lists them. */
	targets: Record<string, string[]>;
}

/** Reads what a token is and what it may do, with the app's own token. Never logs the token. */
export async function debugToken(app: FbApp, token: string, fetchImpl: typeof fetch = (...a) => fetch(...a), version = DEFAULT_FB_VERSION): Promise<TokenInfo> {
	const url = new URL(`${FB_GRAPH}/${version}/debug_token`);
	url.searchParams.set("input_token", token);
	url.searchParams.set("access_token", `${app.appId}|${app.appSecret}`);
	const d = (await getJson(url, fetchImpl, "check the Facebook sign-in")).data ?? {};
	const targets: Record<string, string[]> = {};
	for (const g of d.granular_scopes ?? []) if (g?.scope && Array.isArray(g.target_ids)) targets[g.scope] = g.target_ids.map(String);
	const exp = Number(d.expires_at ?? 0);
	return { type: String(d.type ?? ""), expiresAt: exp > 0 ? exp * 1000 : NO_EXPIRY, scopes: (d.scopes ?? []).map(String), targets };
}

/**
 * Unified login: swaps the code for a token. A system-user token is kept as it is (it doesn't
 * expire and can't be exchanged); a user token is swapped for a long-lived one.
 */
export async function unifiedExchangeCode(
	app: FbApp,
	code: string,
	redirectUri: string,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
	version = DEFAULT_FB_VERSION,
	now = Date.now(),
): Promise<{ accessToken: string; info: TokenInfo }> {
	const short = new URL(`${FB_GRAPH}/${version}/oauth/access_token`);
	short.searchParams.set("client_id", app.appId);
	short.searchParams.set("client_secret", app.appSecret);
	short.searchParams.set("redirect_uri", redirectUri);
	short.searchParams.set("code", code);
	const s = await getJson(short, fetchImpl, "finish the Facebook sign-in");
	let accessToken = String(s.access_token);
	let info = await debugToken(app, accessToken, fetchImpl, version);
	if (info.type === "USER" && info.expiresAt !== NO_EXPIRY && info.expiresAt - now < 7 * 86_400_000) {
		const long = new URL(`${FB_GRAPH}/${version}/oauth/access_token`);
		long.searchParams.set("grant_type", "fb_exchange_token");
		long.searchParams.set("client_id", app.appId);
		long.searchParams.set("client_secret", app.appSecret);
		long.searchParams.set("fb_exchange_token", accessToken);
		const l = await getJson(long, fetchImpl, "get a long-lived Facebook sign-in");
		accessToken = String(l.access_token);
		info = { ...info, expiresAt: now + (l.expires_in ?? 60 * 86_400) * 1000 };
	}
	return { accessToken, info };
}

/**
 * The Instagram professional accounts a unified-login token can act for. Meta returns them in
 * different places depending on how the business portfolio is set up, so three are tried:
 * accounts assigned to the system user, the account IDs in the token's granted permissions,
 * and Pages with a linked Instagram account. The token's own /me is never used: for a
 * system-user token it is the system user, not an Instagram account.
 */
export async function unifiedInstagramAccounts(
	token: string,
	info: TokenInfo,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
	version = DEFAULT_FB_VERSION,
): Promise<{ accounts: Array<{ igUserId: string; username: string }>; tried: string[] }> {
	const found = new Map<string, string>();
	const tried: string[] = [];
	const ask = async (path: string, fields: string) => {
		const url = new URL(`${FB_GRAPH}/${version}/${path}`);
		url.searchParams.set("fields", fields);
		url.searchParams.set("access_token", token);
		return getJson(url, fetchImpl, "find your Instagram account");
	};
	try {
		const d = await ask("me/assigned_instagram_accounts", "id,username");
		for (const a of d.data ?? []) if (a?.id) found.set(String(a.id), String(a.username ?? ""));
		tried.push(`assigned accounts: ${(d.data ?? []).length}`);
	} catch (err) {
		tried.push(`assigned accounts: refused (${err instanceof Error ? err.message.slice(0, 120) : "error"})`);
	}
	const ids = new Set<string>();
	for (const scope of ["instagram_content_publish", "instagram_basic", "instagram_business_content_publish", "instagram_business_basic"]) {
		for (const id of info.targets[scope] ?? []) ids.add(id);
	}
	tried.push(`granted account IDs: ${ids.size}`);
	for (const id of ids) {
		if (found.has(id)) continue;
		try {
			const d = await ask(id, "id,username");
			if (d?.username) found.set(String(d.id ?? id), String(d.username));
		} catch {
			// Not an Instagram account (for example a Page or the business); skip it.
		}
	}
	try {
		const d = await ask("me/accounts", "instagram_business_account{id,username}");
		let n = 0;
		for (const p of d.data ?? []) {
			const ig = p?.instagram_business_account;
			if (ig?.id) {
				n++;
				if (!found.get(String(ig.id))) found.set(String(ig.id), String(ig.username ?? ""));
			}
		}
		tried.push(`Pages with Instagram: ${n}`);
	} catch {
		tried.push("Pages with Instagram: none shared");
	}
	return { accounts: [...found].filter(([, u]) => u).map(([igUserId, username]) => ({ igUserId, username })), tried };
}

async function getJson(url: URL, fetchImpl: typeof fetch, action: string): Promise<any> {
	const res = await fetchImpl(url.href);
	const data = await res.json().catch(() => ({}));
	if (!res.ok || (data as { error?: unknown }).error) throw new InstagramError(describeIgFailure(res.status, data, action), res.status);
	return data;
}

/** Swaps the sign-in code for a user token, then for a long-lived one (about 60 days). */
export async function fbExchangeCode(
	app: FbApp,
	code: string,
	redirectUri: string,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
	version = DEFAULT_FB_VERSION,
	now = Date.now(),
): Promise<{ accessToken: string; expiresAt: number }> {
	const short = new URL(`${FB_GRAPH}/${version}/oauth/access_token`);
	short.searchParams.set("client_id", app.appId);
	short.searchParams.set("client_secret", app.appSecret);
	short.searchParams.set("redirect_uri", redirectUri);
	short.searchParams.set("code", code);
	const s = await getJson(short, fetchImpl, "finish the Facebook sign-in");
	const long = new URL(`${FB_GRAPH}/${version}/oauth/access_token`);
	long.searchParams.set("grant_type", "fb_exchange_token");
	long.searchParams.set("client_id", app.appId);
	long.searchParams.set("client_secret", app.appSecret);
	long.searchParams.set("fb_exchange_token", s.access_token);
	const l = await getJson(long, fetchImpl, "get a long-lived Facebook sign-in");
	return { accessToken: l.access_token, expiresAt: now + (l.expires_in ?? 60 * 86_400) * 1000 };
}

export interface LinkedPage {
	pageId: string;
	pageName: string;
	pageToken: string;
	igUserId: string;
	igUsername?: string;
}

/** The Facebook Pages the user manages that have an Instagram professional account linked. */
export async function fbLinkedPages(userToken: string, fetchImpl: typeof fetch = (...a) => fetch(...a), version = DEFAULT_FB_VERSION): Promise<LinkedPage[]> {
	const url = new URL(`${FB_GRAPH}/${version}/me/accounts`);
	url.searchParams.set("fields", "id,name,access_token,instagram_business_account{id,username}");
	url.searchParams.set("access_token", userToken);
	const d = await getJson(url, fetchImpl, "list your Facebook Pages");
	return (d.data ?? [])
		.filter((p: any) => p.instagram_business_account?.id)
		.map((p: any) => ({
			pageId: String(p.id),
			pageName: String(p.name ?? ""),
			pageToken: String(p.access_token ?? ""),
			igUserId: String(p.instagram_business_account.id),
			igUsername: p.instagram_business_account.username,
		}));
}

export interface PeerPost {
	id: string;
	caption: string;
	mediaType: string;
	productType?: string;
	timestamp: string;
	permalink?: string;
	likes?: number;
	comments?: number;
	views?: number;
}

export interface PeerAccount {
	username: string;
	name?: string;
	biography?: string;
	website?: string;
	followers?: number;
	mediaCount?: number;
	posts: PeerPost[];
}

const MEDIA_FIELDS = "caption,comments_count,like_count,media_type,media_product_type,timestamp,permalink";

/**
 * Reads another Business or Creator account's public profile numbers and recent posts.
 * Asks for Reels views too; if Instagram refuses that field, asks again without it.
 */
export async function businessDiscovery(
	ownIgUserId: string,
	token: string,
	username: string,
	limit: number,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
	version = DEFAULT_FB_VERSION,
): Promise<PeerAccount> {
	const ask = async (mediaFields: string) => {
		const url = new URL(`${FB_GRAPH}/${version}/${ownIgUserId}`);
		url.searchParams.set(
			"fields",
			`business_discovery.username(${username}){username,name,biography,website,followers_count,media_count,media.limit(${limit}){${mediaFields}}}`,
		);
		url.searchParams.set("access_token", token);
		return getJson(url, fetchImpl, `read @${username}`);
	};
	let d: any;
	try {
		d = await ask(`${MEDIA_FIELDS},view_count`);
	} catch (err) {
		if (err instanceof InstagramError && /view_count|field/i.test(err.message)) d = await ask(MEDIA_FIELDS);
		else throw err;
	}
	const b = d.business_discovery;
	if (!b) throw new Error(`Instagram returned nothing for @${username}. It may be a personal (not Business or Creator) account, age-gated, or the name is wrong.`);
	return {
		username: b.username ?? username,
		name: b.name,
		biography: b.biography,
		website: b.website,
		followers: b.followers_count,
		mediaCount: b.media_count,
		posts: (b.media?.data ?? []).map((m: any) => ({
			id: String(m.id),
			caption: String(m.caption ?? ""),
			mediaType: String(m.media_type ?? ""),
			productType: m.media_product_type,
			timestamp: String(m.timestamp ?? ""),
			permalink: m.permalink,
			likes: typeof m.like_count === "number" ? m.like_count : undefined,
			comments: typeof m.comments_count === "number" ? m.comments_count : undefined,
			views: typeof m.view_count === "number" ? m.view_count : undefined,
		})),
	};
}
