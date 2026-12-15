import { describe, expect, it } from "vitest";
import { memoryKV, mockFetch, type RecordedCall } from "./helpers";
import { captionCounts, cleanUsername, igExchangeCode, InstagramClient } from "../src/instagram";
import { IgStore, putPublicMedia, readPublicMedia } from "../src/ig-store";
import {
	accountToken,
	igDraftPost,
	igPublishPost,
	igSchedulePost,
	igListScheduled,
	igConnectAccount,
	publishDueInstagramPosts,
	refreshInstagramTokens,
	type IgContext,
} from "../src/ig-tools";
import { Store } from "../src/store";

const SECRET = "test-secret-key";
const MEMBER = "member123";
const JPEG = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).buffer;
const PNG = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer;
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-15T12:00:00Z");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const form = (call: RecordedCall) => new URLSearchParams(call.body ?? "");

/** A fake Instagram that answers every call the publisher makes. */
function fakeInstagram(opts: { status?: string; failPublish?: number } = {}) {
	let n = 0;
	return mockFetch([
		(c) => (c.url.includes("/media_publish") ? (opts.failPublish ? json({ error: { message: "busy" } }, opts.failPublish) : json({ id: "MEDIA1" })) : undefined),
		(c) => (c.method === "POST" && c.url.endsWith("/media") ? json({ id: `C${++n}` }) : undefined),
		(c) => (c.url.includes("fields=status_code") ? json({ status_code: opts.status ?? "FINISHED" }) : undefined),
		(c) => (c.url.includes("fields=permalink") ? json({ permalink: "https://www.instagram.com/p/ABC/" }) : undefined),
		(c) => (c.url.startsWith("https://img.example/") ? new Response(JPEG(), { headers: { "content-type": "image/jpeg" } }) : undefined),
		(c) => (c.url.includes("refresh_access_token") ? json({ access_token: "REFRESHED", expires_in: 60 * 86_400 }) : undefined),
	]);
}

async function setup(f = fakeInstagram(), issuedAt = NOW - 2 * DAY, expiresAt = NOW + 50 * DAY) {
	const kv = memoryKV();
	const c: IgContext = {
		memberId: MEMBER,
		kv,
		origin: "https://postline.example",
		secret: SECRET,
		configured: true,
		fetchImpl: f.fetch,
		now: () => new Date(NOW),
		sleep: async () => {},
	};
	await new IgStore(kv, MEMBER, SECRET).saveAccount({ igUserId: "IG1", username: "pehlaorder_", accessToken: "TOKEN1", expiresAt, issuedAt });
	return { kv, c, f };
}

async function upload(kv: KVNamespace, bytes = JPEG()) {
	return new Store(kv, MEMBER).saveUploadedImage(bytes, "slide.jpg", "image/jpeg");
}

describe("instagram helpers", () => {
	it("counts hashtags and mentions", () => {
		expect(captionCounts("Hi #one #two @shop and email a@b.com")).toEqual({ hashtags: 2, mentions: 1 });
	});
	it("cleans usernames from @names and profile links", () => {
		expect(cleanUsername("@Naqsh.E_Alam")).toBe("naqsh.e_alam");
		expect(cleanUsername("https://www.instagram.com/home_decorobsession/")).toBe("home_decorobsession");
		expect(() => cleanUsername("not a name!")).toThrow();
	});
	it("public media addresses are random and readable only by exact token", async () => {
		const kv = memoryKV();
		const t = await putPublicMedia(kv, JPEG());
		expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(await readPublicMedia(kv, t)).not.toBeNull();
		expect(await readPublicMedia(kv, "../igacct:x")).toBeNull();
	});
});

describe("sign-in", () => {
	it("swaps the code (minus #_) for a short token, then a long-lived one", async () => {
		const f = mockFetch([
			(c) => (c.url === "https://api.instagram.com/oauth/access_token" ? json({ data: [{ access_token: "SHORT", user_id: 42, permissions: "instagram_business_basic" }] }) : undefined),
			(c) => (c.url.startsWith("https://graph.instagram.com/access_token") ? json({ access_token: "LONG", token_type: "bearer", expires_in: 5183944 }) : undefined),
		]);
		const t = await igExchangeCode({ appId: "APP", appSecret: "SEC" }, "abc#_", "https://p.example/instagram/callback", f.fetch, NOW);
		expect(form(f.calls[0]).get("code")).toBe("abc");
		expect(form(f.calls[0]).get("grant_type")).toBe("authorization_code");
		expect(f.calls[1].url).toContain("grant_type=ig_exchange_token");
		expect(t).toMatchObject({ accessToken: "LONG", userId: "42", expiresAt: NOW + 5183944 * 1000 });
	});

	it("stores the token encrypted, never in plain text", async () => {
		const { kv } = await setup();
		const raw = JSON.stringify([...(kv as any).data.entries()]);
		expect(raw).not.toContain("TOKEN1");
		const acct = (await new IgStore(kv, MEMBER, SECRET).listAccounts())[0];
		expect(await new IgStore(kv, MEMBER, SECRET).token(acct)).toBe("TOKEN1");
	});

	it("connect link needs the app to be set up", async () => {
		const { c } = await setup();
		await expect(igConnectAccount({ ...c, configured: false })).rejects.toThrow(/isn't set up/);
		expect(await igConnectAccount(c)).toMatch(/https:\/\/postline\.example\/instagram\/connect\/[A-Za-z0-9_-]+/);
	});
});

describe("client", () => {
	it("sends the token in the POST body, not the URL, with alt text, caption and collaborators", async () => {
		const f = fakeInstagram();
		await new InstagramClient("SECRET_TOKEN", "v26.0", f.fetch).createImageContainer("IG1", {
			imageUrl: "https://p.example/ig-media/x.jpg",
			altText: "A pink baby set",
			caption: "Hello",
			collaborators: ["naqsh"],
		});
		const call = f.calls[0];
		expect(call.url).toBe("https://graph.instagram.com/v26.0/IG1/media");
		expect(call.url).not.toContain("SECRET_TOKEN");
		const b = form(call);
		expect(b.get("access_token")).toBe("SECRET_TOKEN");
		expect(b.get("alt_text")).toBe("A pink baby set");
		expect(b.get("caption")).toBe("Hello");
		expect(b.get("collaborators")).toBe('["naqsh"]');
	});
});

describe("draft", () => {
	it("refuses a PNG (Instagram takes JPEG only)", async () => {
		const { c, kv } = await setup();
		const id = await upload(kv, PNG());
		await expect(igDraftPost(c, { caption: "Hi", images: [{ upload_id: id, alt_text: "x" }], collaborators: [] })).rejects.toThrow(/JPEG/);
	});
	it("refuses more than 30 hashtags", async () => {
		const { c, kv } = await setup();
		const id = await upload(kv);
		const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ");
		await expect(igDraftPost(c, { caption: tags, images: [{ upload_id: id, alt_text: "x" }], collaborators: [] })).rejects.toThrow(/30 hashtags/);
	});
	it("returns a preview with the fold, account and collab invites, and posts nothing", async () => {
		const { c, kv, f } = await setup();
		const id = await upload(kv);
		const out = await igDraftPost(c, { caption: "Hand-embroidered newborn gift sets. ".repeat(5), images: [{ upload_id: id, alt_text: "Pink set" }], collaborators: ["@Naqsh", "@pehlaorder_"] });
		expect(out).toContain("DRAFT — not on Instagram yet.");
		expect(out).toContain("Account: @pehlaorder_");
		expect(out).toContain("Collab invites: @naqsh (each must accept)");
		expect(out).toContain("shown before \"more\"");
		expect(f.calls.filter((x) => x.url.includes("graph.instagram.com"))).toHaveLength(0);
	});
});

const draftIdOf = (out: string) => out.match(/draft_id: (\S+)/)![1];

describe("publish now", () => {
	it("publishes a photo, records it, and deletes the draft, upload and public copy", async () => {
		const { c, kv, f } = await setup();
		const id = await upload(kv);
		const d = draftIdOf(await igDraftPost(c, { caption: "Shop of the week", images: [{ upload_id: id, alt_text: "Pink set" }], collaborators: ["naqsh"] }));
		const out = await igPublishPost(c, { draft_id: d });
		expect(out).toContain("PUBLISHED on Instagram as @pehlaorder_");
		expect(out).toContain("https://www.instagram.com/p/ABC/");
		const create = f.calls.find((x) => x.method === "POST" && x.url.endsWith("/media"))!;
		expect(form(create).get("image_url")).toMatch(/^https:\/\/postline\.example\/ig-media\/[A-Za-z0-9_-]+\.jpg$/);
		expect([...(kv as any).data.keys()].filter((k: string) => k.startsWith("igpub:"))).toHaveLength(0);
		expect([...(kv as any).data.keys()].filter((k: string) => k.startsWith("igdraft:") || k.startsWith("upimg:"))).toHaveLength(0);
		expect([...(kv as any).data.keys()].some((k: string) => k === `igpost:${MEMBER}:MEDIA1`)).toBe(true);
	});

	it("publishes a carousel as child containers plus one carousel container", async () => {
		const { c, f } = await setup();
		const d = draftIdOf(
			await igDraftPost(c, {
				caption: "Gift ideas",
				images: [1, 2, 3].map((n) => ({ url: `https://img.example/${n}.jpg`, alt_text: `Slide ${n}` })),
				collaborators: [],
			}),
		);
		await igPublishPost(c, { draft_id: d });
		const creates = f.calls.filter((x) => x.method === "POST" && x.url.endsWith("/media")).map(form);
		expect(creates.slice(0, 3).every((b) => b.get("is_carousel_item") === "true" && !b.get("caption"))).toBe(true);
		expect(creates[3].get("media_type")).toBe("CAROUSEL");
		expect(creates[3].get("children")).toBe("C1,C2,C3");
		expect(creates[3].get("caption")).toBe("Gift ideas");
	});

	it("stops without publishing when Instagram can't prepare the image", async () => {
		const { c, kv, f } = await setup(fakeInstagram({ status: "ERROR" }));
		const id = await upload(kv);
		const d = draftIdOf(await igDraftPost(c, { caption: "x", images: [{ upload_id: id, alt_text: "x" }], collaborators: [] }));
		await expect(igPublishPost(c, { draft_id: d })).rejects.toThrow(/Nothing was posted/);
		expect(f.calls.some((x) => x.url.includes("media_publish"))).toBe(false);
		expect([...(kv as any).data.keys()].filter((k: string) => k.startsWith("igpub:"))).toHaveLength(0);
	});
});

describe("schedule and the cron", () => {
	it("freezes the images, then publishes when due", async () => {
		const { c, kv, f } = await setup();
		const id = await upload(kv);
		const d = draftIdOf(await igDraftPost(c, { caption: "Later", images: [{ upload_id: id, alt_text: "x" }], collaborators: [] }));
		const out = await igSchedulePost(c, { draft_id: d, publish_at: "2026-12-16T14:30:00Z" });
		expect(out).toContain("SCHEDULED for Instagram");
		expect(await igListScheduled(c)).toContain("@pehlaorder_");
		expect([...(kv as any).data.keys()].filter((k: string) => k.startsWith("upimg:"))).toHaveLength(0);

		const early = await publishDueInstagramPosts({ kv, secret: SECRET, origin: c.origin, fetchImpl: f.fetch, now: () => new Date(NOW), sleep: async () => {} });
		expect(early).toHaveLength(0);
		const log = await publishDueInstagramPosts({ kv, secret: SECRET, origin: c.origin, fetchImpl: f.fetch, now: () => new Date("2026-12-16T14:31:00Z"), sleep: async () => {} });
		expect(log[0]).toMatch(/instagram published .* as MEDIA1/);
		expect([...(kv as any).data.keys()].filter((k: string) => k.startsWith("igsched:") || k.startsWith("igmedia:"))).toHaveLength(0);
		expect(log.join(" ")).not.toContain("TOKEN1");
	});

	it("retries a temporary Instagram failure, then marks it failed", async () => {
		const f = fakeInstagram({ failPublish: 503 });
		const { c, kv } = await setup(f);
		const id = await upload(kv);
		const d = draftIdOf(await igDraftPost(c, { caption: "x", images: [{ upload_id: id, alt_text: "x" }], collaborators: [] }));
		await igSchedulePost(c, { draft_id: d, publish_at: "2026-12-16T14:30:00Z" });
		const due = () => publishDueInstagramPosts({ kv, secret: SECRET, origin: c.origin, fetchImpl: f.fetch, now: () => new Date("2026-12-16T15:00:00Z"), sleep: async () => {} });
		expect((await due())[0]).toContain("will retry");
		await due();
		expect((await due())[0]).toContain("failed");
		expect(await igListScheduled(c)).toContain("FAILED");
	});

	it("refuses times under 10 minutes or over 90 days ahead", async () => {
		const { c, kv } = await setup();
		const id = await upload(kv);
		const d = draftIdOf(await igDraftPost(c, { caption: "x", images: [{ upload_id: id, alt_text: "x" }], collaborators: [] }));
		await expect(igSchedulePost(c, { draft_id: d, publish_at: "2026-12-15T12:05:00Z" })).rejects.toThrow(/10 minutes/);
		await expect(igSchedulePost(c, { draft_id: d, publish_at: "2027-04-01T12:00:00Z" })).rejects.toThrow(/90 days/);
	});
});

describe("sign-in renewal", () => {
	it("renews a token close to expiry that is over a day old", async () => {
		const { c, kv } = await setup(fakeInstagram(), NOW - 45 * DAY, NOW + 10 * DAY);
		const acct = (await new IgStore(kv, MEMBER, SECRET).listAccounts())[0];
		expect(await accountToken(c, acct)).toBe("REFRESHED");
		expect((await new IgStore(kv, MEMBER, SECRET).listAccounts())[0].tokenExpiresAt).toBe(NOW + 60 * DAY);
	});
	it("leaves a fresh token alone, and the daily run renews only what needs it", async () => {
		const f = fakeInstagram();
		const { kv } = await setup(f, NOW - 2 * DAY, NOW + 58 * DAY);
		expect(await refreshInstagramTokens({ kv, secret: SECRET, fetchImpl: f.fetch, now: () => new Date(NOW) })).toHaveLength(0);
		expect(f.calls.some((x) => x.url.includes("refresh_access_token"))).toBe(false);
	});
	it("says clearly when a sign-in has expired", async () => {
		const { c, kv } = await setup(fakeInstagram(), NOW - 70 * DAY, NOW - DAY);
		const acct = (await new IgStore(kv, MEMBER, SECRET).listAccounts())[0];
		await expect(accountToken(c, acct)).rejects.toThrow(/expired.*ig_connect_account/);
	});
});

import { auditCaption } from "../src/ig-audit";

describe("caption check", () => {
	it("passes a clean caption", () => {
		const r = auditCaption({
			caption: "Hand-embroidered newborn gift sets from a Lahore home studio.\n\nEvery rose is stitched by hand.\n\n#PehlaOrder #NewbornGifts #HandEmbroidery",
			altTexts: ["Pink cotton baby bedding set with embroidered roses in a gift basket"],
		});
		expect(r.fix).toEqual([]);
		expect(r.consider).toEqual([]);
	});
	it("flags a long hook, hashtag walls, bait and stock openers", () => {
		const r = auditCaption({
			caption: "Let's talk about " + "x".repeat(130) + "\nComment YES below!\n" + Array.from({ length: 8 }, (_, i) => `#t${i}`).join(" "),
			altTexts: ["x"],
		});
		const all = r.fix.join(" ");
		expect(all).toMatch(/first line/);
		expect(all).toMatch(/8 hashtags/);
		expect(all).toMatch(/Engagement bait/);
		expect(all).toMatch(/stock opener/);
		expect(r.consider.join(" ")).toMatch(/Alt text for image 1 is very short/);
	});
	it("notes that caption links aren't clickable, and shows in the draft preview", async () => {
		expect(auditCaption({ caption: "Order: https://shop.pehlaorder.com/?from=ig", altTexts: ["A long enough description"] }).consider.join(" ")).toMatch(/aren't clickable/);
		const { c, kv } = await setup();
		const id = await upload(kv);
		const out = await igDraftPost(c, { caption: "Shop: naqsh-e-alam.pehlaorder.com", images: [{ upload_id: id, alt_text: "Pink set in a basket" }], collaborators: [] });
		expect(out).toContain("----- caption check -----");
		expect(out).toContain("aren't clickable");
	});
});
