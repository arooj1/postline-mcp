import { describe, expect, it } from "vitest";
import { memoryKV, mockFetch } from "./helpers";
import { debugToken, NO_EXPIRY, unifiedAuthorizeUrl, unifiedExchangeCode, unifiedInstagramAccounts } from "../src/facebook";
import { IgStore, saveResearchLink } from "../src/ig-store";
import { accountToken, igConnectAccount, igDraftPost, igListAccounts, igPublishPost, refreshInstagramTokens, type IgContext } from "../src/ig-tools";
import { igPeerPosts, peerResearchConnect, type PeerContext } from "../src/peer-tools";
import { Store } from "../src/store";

const SECRET = "test-secret-key";
const MEMBER = "member123";
const APP = { appId: "APPID", appSecret: "APPSECRET" };
const NOW = Date.parse("2026-12-15T12:00:00Z");
const JPEG = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).buffer;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

const debugSystemUser = (targets: string[] = []) =>
	json({
		data: {
			type: "SYSTEM_USER",
			expires_at: 0,
			scopes: ["instagram_basic", "instagram_content_publish"],
			granular_scopes: [{ scope: "instagram_content_publish", target_ids: targets }],
		},
	});

describe("unified login sign-in", () => {
	it("sends config_id instead of scopes", () => {
		const u = new URL(unifiedAuthorizeUrl(APP, "1217318333959628", "https://p.example/facebook/callback", "STATE"));
		expect(u.searchParams.get("config_id")).toBe("1217318333959628");
		expect(u.searchParams.get("scope")).toBeNull();
		expect(u.searchParams.get("response_type")).toBe("code");
		expect(u.searchParams.get("override_default_response_type")).toBe("true");
		expect(u.searchParams.get("state")).toBe("STATE");
	});

	it("keeps a system-user token as it is and records that it never expires", async () => {
		const f = mockFetch([
			(c) => (c.url.includes("oauth/access_token") && c.url.includes("code=") ? json({ access_token: "SUAT" }) : undefined),
			(c) => (c.url.includes("/debug_token") ? debugSystemUser(["IG1"]) : undefined),
		]);
		const { accessToken, info } = await unifiedExchangeCode(APP, "CODE", "https://p.example/facebook/callback", f.fetch, "v25.0", NOW);
		expect(accessToken).toBe("SUAT");
		expect(info.expiresAt).toBe(NO_EXPIRY);
		expect(info.targets.instagram_content_publish).toEqual(["IG1"]);
		expect(f.calls.some((c) => c.url.includes("fb_exchange_token"))).toBe(false);
		// The app token for debug_token is the app ID and secret, as Meta documents.
		expect(decodeURIComponent(f.calls.find((c) => c.url.includes("debug_token"))!.url)).toContain("access_token=APPID|APPSECRET");
	});

	it("swaps a short user token for a long-lived one", async () => {
		const f = mockFetch([
			(c) => (c.url.includes("fb_exchange_token=SHORT") ? json({ access_token: "LONG", expires_in: 5_000_000 }) : undefined),
			(c) => (c.url.includes("oauth/access_token") && c.url.includes("code=") ? json({ access_token: "SHORT" }) : undefined),
			(c) => (c.url.includes("/debug_token") ? json({ data: { type: "USER", expires_at: Math.floor(NOW / 1000) + 3600, scopes: [] } }) : undefined),
		]);
		const { accessToken, info } = await unifiedExchangeCode(APP, "CODE", "https://p.example/cb", f.fetch, "v25.0", NOW);
		expect(accessToken).toBe("LONG");
		expect(info.expiresAt).toBe(NOW + 5_000_000_000);
	});

	it("finds the Instagram account through assigned accounts, granted IDs or Pages, and never uses /me itself", async () => {
		const assigned = mockFetch([(c) => (c.url.includes("/me/assigned_instagram_accounts") ? json({ data: [{ id: "IG1", username: "pehlaorder_" }] }) : json({ data: [] }))]);
		const info = await debugToken(APP, "SUAT", mockFetch([() => debugSystemUser()]).fetch);
		expect((await unifiedInstagramAccounts("SUAT", info, assigned.fetch)).accounts).toEqual([{ igUserId: "IG1", username: "pehlaorder_" }]);

		// Same business portfolio: assigned list empty, but the token's grant names the account.
		const granted = mockFetch([
			(c) => (c.url.includes("/me/assigned_instagram_accounts") ? json({ data: [] }) : undefined),
			(c) => (c.url.includes("/me/accounts") ? json({ data: [] }) : undefined),
			(c) => (c.url.includes("/IG2?") ? json({ id: "IG2", username: "pehlaorder_" }) : undefined),
			(c) => (c.url.includes("/BIZ9?") ? json({ error: { message: "not an IG user", code: 100 } }, 400) : undefined),
		]);
		const info2 = { ...info, targets: { instagram_content_publish: ["IG2", "BIZ9"] } };
		expect((await unifiedInstagramAccounts("SUAT", info2, granted.fetch)).accounts).toEqual([{ igUserId: "IG2", username: "pehlaorder_" }]);
		expect(granted.calls.some((c) => /\/me\?/.test(c.url))).toBe(false);

		const pages = mockFetch([
			(c) => (c.url.includes("/me/assigned_instagram_accounts") ? json({ error: { message: "nope", code: 100 } }, 400) : undefined),
			(c) => (c.url.includes("/me/accounts") ? json({ data: [{ instagram_business_account: { id: "IG3", username: "shop" } }] }) : undefined),
		]);
		const found = await unifiedInstagramAccounts("SUAT", info, pages.fetch);
		expect(found.accounts).toEqual([{ igUserId: "IG3", username: "shop" }]);
		expect(found.tried.join(" ")).toContain("refused");
	});
});

async function unifiedSetup() {
	const kv = memoryKV();
	const f = mockFetch([
		(c) => (c.url.includes("/media_publish") ? json({ id: "MEDIA1" }) : undefined),
		(c) => (c.method === "POST" && c.url.endsWith("/media") ? json({ id: "C1" }) : undefined),
		(c) => (c.url.includes("fields=status_code") ? json({ status_code: "FINISHED" }) : undefined),
		(c) => (c.url.includes("fields=permalink") ? json({ permalink: "https://www.instagram.com/p/XYZ/" }) : undefined),
		(c) => (c.url.includes("business_discovery") ? json({ business_discovery: { username: "peer", followers_count: 100, media: { data: [] } } }) : undefined),
	]);
	const c: IgContext = { memberId: MEMBER, kv, origin: "https://postline.example", secret: SECRET, configured: true, unified: true, fetchImpl: f.fetch, now: () => new Date(NOW), sleep: async () => {} };
	await new IgStore(kv, MEMBER, SECRET).saveAccount({ igUserId: "IG1", username: "pehlaorder_", accessToken: "SUAT", expiresAt: NO_EXPIRY, issuedAt: NOW - 400 * 86_400_000, host: "facebook" });
	return { kv, c, f };
}

describe("posting through unified login", () => {
	it("publishes on graph.facebook.com, never graph.instagram.com, with the token in the body", async () => {
		const { kv, c, f } = await unifiedSetup();
		const id = await new Store(kv, MEMBER).saveUploadedImage(JPEG(), "slide.jpg", "image/jpeg");
		const d = (await igDraftPost(c, { caption: "How ordering works", images: [{ upload_id: id, alt_text: "Phone showing a shop" }], collaborators: [] })).match(/draft_id: (\S+)/)![1];
		const out = await igPublishPost(c, { draft_id: d });
		expect(out).toContain("PUBLISHED on Instagram as @pehlaorder_");
		const igCalls = f.calls.filter((x) => !x.url.startsWith("https://postline.example"));
		expect(igCalls.length).toBeGreaterThan(0);
		expect(igCalls.every((x) => x.url.startsWith("https://graph.facebook.com/v25.0/"))).toBe(true);
		// Posting calls carry the token in the POST body, not the address.
		expect(igCalls.filter((x) => x.method === "POST").every((x) => !x.url.includes("SUAT"))).toBe(true);
	});

	it("doesn't try to renew a system-user token, and lists it as not expiring", async () => {
		const { c, f } = await unifiedSetup();
		const account = (await new IgStore(c.kv, MEMBER, SECRET).getAccount("IG1"))!;
		expect(await accountToken(c, account)).toBe("SUAT");
		await refreshInstagramTokens({ kv: c.kv, secret: SECRET, fetchImpl: f.fetch, now: c.now });
		expect(f.calls).toHaveLength(0);
		expect(await igListAccounts(c)).toContain("doesn't expire");
	});

	it("the connect link explains the business sign-in", async () => {
		const { c } = await unifiedSetup();
		expect(await igConnectAccount(c)).toMatch(/business portfolio/);
	});
});

describe("peer research through unified login", () => {
	it("uses the connected account's business token, with no separate Facebook sign-in", async () => {
		const { kv, f } = await unifiedSetup();
		const p: PeerContext = { memberId: MEMBER, kv, origin: "https://postline.example", secret: SECRET, configured: true, unified: true, fetchImpl: f.fetch };
		const out = await igPeerPosts(p, { username: "@peer", limit: 5 });
		expect(out).toContain("@peer");
		const call = f.calls.find((x) => x.url.includes("business_discovery"))!;
		expect(decodeURIComponent(call.url)).toContain("graph.facebook.com/v25.0/IG1?fields=business_discovery.username(peer)");
	});

	it("peer_research_connect hands out the one shared sign-in link", async () => {
		const kv = memoryKV();
		const p: PeerContext = { memberId: MEMBER, kv, origin: "https://postline.example", secret: SECRET, configured: true, unified: true };
		expect(await peerResearchConnect(p)).toContain("https://postline.example/instagram/connect/");
	});

	it("explains the fix when Meta refuses the system-user token (code 10)", async () => {
		const kv = memoryKV();
		await new IgStore(kv, MEMBER, SECRET).saveAccount({ igUserId: "IG1", username: "pehlaorder_", accessToken: "SUAT", expiresAt: NO_EXPIRY, issuedAt: NOW, host: "facebook" });
		const f = mockFetch([() => json({ error: { message: "(#10) Application does not have permission for this action", code: 10 } }, 403)]);
		const base: PeerContext = { memberId: MEMBER, kv, origin: "https://postline.example", secret: SECRET, configured: true, unified: true, fetchImpl: f.fetch };
		await expect(igPeerPosts(base, { username: "nike", limit: 3 })).rejects.toThrow(/FACEBOOK_RESEARCH_CONFIG_ID/);
		await expect(igPeerPosts({ ...base, researchConfig: true }, { username: "nike", limit: 3 })).rejects.toThrow(/peer_research_connect/);
	});

	it("with a research configuration, uses its own sign-in link and its Page token first", async () => {
		const kv = memoryKV();
		await new IgStore(kv, MEMBER, SECRET).saveAccount({ igUserId: "IG1", username: "pehlaorder_", accessToken: "SUAT", expiresAt: NO_EXPIRY, issuedAt: NOW, host: "facebook" });
		await saveResearchLink(kv, MEMBER, SECRET, { igUserId: "IG1", pageName: "Pehla Order", userToken: "USER", pageToken: "PAGE", userTokenExpiresAt: NOW + 50 * 86_400_000 });
		const f = mockFetch([(c) => (c.url.includes("business_discovery") ? json({ business_discovery: { username: "peer", followers_count: 10, media: { data: [] } } }) : undefined)]);
		const p: PeerContext = { memberId: MEMBER, kv, origin: "https://postline.example", secret: SECRET, configured: true, unified: true, researchConfig: true, fetchImpl: f.fetch, now: () => new Date(NOW) };
		expect(await peerResearchConnect(p)).toContain("https://postline.example/facebook/connect/");
		await igPeerPosts(p, { username: "peer", limit: 3 });
		expect(f.calls[0].url).toContain("access_token=PAGE");
	});
});

describe("photo stories", () => {
	it("drafts a story with no caption, publishes it as media_type STORIES, and can be scheduled", async () => {
		const { kv, c, f } = await unifiedSetup();
		const { igDraftStory, igSchedulePost, igListScheduled } = await import("../src/ig-tools");
		const store = new Store(kv, MEMBER);
		const id = await store.saveUploadedImage(JPEG(), "story.jpg", "image/jpeg");
		const preview = await igDraftStory(c, { image: { upload_id: id }, note: "Post 2 reshare" });
		expect(preview).toContain("DRAFT STORY");
		expect(preview).toContain("link stickers");
		const draftId = preview.match(/draft_id: (\S+)/)![1];
		expect(await igPublishPost(c, { draft_id: draftId })).toContain("(story, visible for 24 hours)");
		const create = f.calls.find((x) => x.method === "POST" && x.url.endsWith("/media"))!;
		const body = new URLSearchParams(create.body ?? "");
		expect(body.get("media_type")).toBe("STORIES");
		expect(body.get("caption")).toBeNull();
		expect(body.get("alt_text")).toBeNull();

		const id2 = await store.saveUploadedImage(JPEG(), "story2.jpg", "image/jpeg");
		const d2 = (await igDraftStory(c, { image: { upload_id: id2 } })).match(/draft_id: (\S+)/)![1];
		await igSchedulePost(c, { draft_id: d2, publish_at: "2026-12-16T21:00:00+05:00" });
		expect(await igListScheduled(c)).toContain("story (photo)");
	});
});

describe("post insights", () => {
	it("lists recent posts and reads insights with the research token first, skipping metrics Instagram refuses", async () => {
		const { kv, c } = await unifiedSetup();
		await saveResearchLink(kv, MEMBER, SECRET, { igUserId: "IG1", pageName: "Pehla Order", userToken: "USER", pageToken: "PAGE", userTokenExpiresAt: NOW + 50 * 86_400_000 });
		const f = mockFetch([
			(x) => (x.url.includes("/IG1/media?") ? json({ data: [{ id: "M1", caption: "How ordering works", media_type: "CAROUSEL_ALBUM", media_product_type: "FEED", timestamp: "2026-12-16T15:30:00+0000", permalink: "https://www.instagram.com/p/A/" }] }) : undefined),
			(x) => (x.url.includes("/M1/insights") && x.url.includes("%2C") ? json({ error: { message: "metric follows not supported", code: 100 } }, 400) : undefined),
			(x) => (x.url.includes("/M1/insights") && x.url.includes("metric=follows") ? json({ error: { message: "not supported", code: 100 } }, 400) : undefined),
			(x) => {
				const m = new URL(x.url).searchParams.get("metric");
				const v: Record<string, number> = { views: 400, reach: 200, saved: 6, shares: 4, likes: 20, comments: 2, total_interactions: 32, profile_visits: 5 };
				return x.url.includes("/M1/insights") && m && v[m] !== undefined ? json({ data: [{ name: m, total_value: { value: v[m] } }] }) : undefined;
			},
		]);
		const { igPostInsights } = await import("../src/ig-tools");
		const out = await igPostInsights({ ...c, fetchImpl: f.fetch }, { limit: 5 });
		expect(out).toContain("views 400 · reach 200 · saves 6 · shares 4");
		expect(out).toContain("follows –");
		expect(out).toContain("saves+shares per 100 reached 5.0");
		expect(f.calls.filter((x) => x.url.includes("/M1/insights")).every((x) => x.url.includes("access_token=PAGE"))).toBe(true);
		// Instagram gave no followers split here, so that line is left out and nothing fails.
		expect(out).not.toContain("Whole account");
	});

	it("shows watch time and skip rate for a Reel, and the account's followers / non-followers split", async () => {
		const { kv, c } = await unifiedSetup();
		await saveResearchLink(kv, MEMBER, SECRET, { igUserId: "IG1", pageName: "Pehla Order", userToken: "USER", pageToken: "PAGE", userTokenExpiresAt: NOW + 50 * 86_400_000 });
		const f = mockFetch([
			(x) => (x.url.includes("/IG1/media?") ? json({ data: [{ id: "R1", caption: "Hands at work", media_type: "VIDEO", media_product_type: "REELS", timestamp: "2026-12-22T14:00:00+0000" }] }) : undefined),
			(x) => {
				if (!x.url.includes("/R1/insights")) return undefined;
				const asked = (new URL(x.url).searchParams.get("metric") ?? "").split(",");
				// A Reel is never asked for the metrics Instagram refuses on Reels.
				if (asked.includes("follows") || asked.includes("profile_visits")) return json({ error: { message: "not supported", code: 100 } }, 400);
				const v: Record<string, number> = { views: 900, reach: 700, saved: 3, shares: 11, likes: 40, comments: 4, total_interactions: 58, ig_reels_avg_watch_time: 4200, ig_reels_video_view_total_time: 3_780_000, reels_skip_rate: 38 };
				return json({ data: asked.filter((m) => v[m] !== undefined).map((m) => ({ name: m, values: [{ value: v[m] }] })) });
			},
			(x) =>
				x.url.includes("/IG1/insights") && x.url.includes("breakdown=follow_type")
					? json({ data: [{ name: "views", total_value: { value: 1000, breakdowns: [{ dimension_keys: ["follow_type"], results: [{ dimension_values: ["FOLLOWER"], value: 250 }, { dimension_values: ["NON_FOLLOWER"], value: 750 }] }] } }] })
					: undefined,
		]);
		const { igPostInsights, watchSeconds } = await import("../src/ig-tools");
		const out = await igPostInsights({ ...c, fetchImpl: f.fetch }, { limit: 5 });
		expect(out).toContain("Reel · Hands at work");
		expect(out).toContain("views 900 · reach 700 · average watch 4.2 s · total watch 63.0 min · skipped in first 3 s 38%");
		expect(out).toContain("saves 3 · shares 11 · likes 40 · comments 4 · saves+shares per 100 reached 2.0");
		expect(out).toContain("Whole account, last 28 days: 1000 views, 750 (75%) from people who don't follow yet and 250 from followers.");
		// One insights request for the Reel: the metric list fits, so there is no metric-by-metric retry.
		expect(f.calls.filter((x) => x.url.includes("/R1/insights")).length).toBe(1);
		// Seconds stay seconds; milliseconds are converted.
		expect(watchSeconds(6.5, 300)).toEqual({ avg: 6.5, total: 300 });
		expect(watchSeconds(undefined, 5)).toEqual({});
	});
});
