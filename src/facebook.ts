/**
 * Facebook Login for Business, used only to read other Instagram Business and Creator accounts'
 * public posts through Instagram's Business Discovery (for peer research). Nothing here publishes.
 * Needs the user's Instagram account linked to a Facebook Page they manage.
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
