/**
 * Sign-in flow. postline is an OAuth server to Claude and an OAuth client to LinkedIn:
 *
 *   Claude -> /authorize -> consent page -> LinkedIn sign-in -> /callback -> back to Claude
 *
 * Structure adapted from Cloudflare's remote-mcp-github-oauth demo
 * (MIT, Copyright (c) 2025 Cloudflare, Inc.; see THIRD_PARTY_NOTICES.md).
 */

import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { IMPORT_LIMITS, sanitizeImportedPosts } from "./importer";
import {
	IMPORT_PAGE_HEADERS,
	renderImageUploadExpired,
	renderImageUploadPage,
	renderImportExpired,
	renderImportPage,
	renderPdfUploadExpired,
	renderPdfUploadPage,
} from "./import-page";
import { FEED_POST_LIMIT } from "./feed";
import { LinkedInClient } from "./linkedin";
import { igAuthorizeUrl, igExchangeCode, InstagramClient } from "./instagram";
import { consumeFbConnectTicket, consumeIgConnectTicket, IgStore, readFbConnectTicket, readIgConnectTicket, readPublicMedia, saveResearchLink } from "./ig-store";
import { fbAuthorizeUrl, fbExchangeCode, fbLinkedPages, NO_EXPIRY, unifiedAuthorizeUrl, unifiedExchangeCode, unifiedInstagramAccounts } from "./facebook";
import {
	consumeImportTicket,
	consumePdfUploadTicket,
	readImageUploadTicket,
	readImportTicket,
	readPdfUploadTicket,
	readFeed,
	recordImageUpload,
	Store,
} from "./store";
import { checkImage, checkPdf, MAX_IMAGE_BYTES, MAX_PDF_BYTES, type Props } from "./tools";
import {
	addApprovedClient,
	bindStateToSession,
	createOAuthState,
	generateCSRFProtection,
	isClientApproved,
	OAuthError,
	renderApprovalDialog,
	sanitizeText,
	validateCSRFToken,
	validateOAuthState,
} from "./workers-oauth-utils";

export const LINKEDIN_AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
export const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
export const LINKEDIN_SCOPES = "openid profile w_member_social";

type Bindings = Env & { OAUTH_PROVIDER: OAuthHelpers };
const app = new Hono<{ Bindings: Bindings }>();

/** Parses ALLOWED_MEMBER_IDS ("abc, def") into a set. */
export function parseAllowlist(value: string | undefined): Set<string> {
	return new Set(
		(value ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
	);
}

app.get("/", (c) =>
	c.text("postline-mcp is running. Add this server's /mcp URL to Claude as a custom connector.\nhttps://github.com/arooj1/postline-mcp"),
);

app.get("/authorize", async (c) => {
	const oauthReqInfo = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
	const { clientId } = oauthReqInfo;
	if (!clientId) return c.text("Invalid request", 400);

	if (await isClientApproved(c.req.raw, clientId, c.env.COOKIE_ENCRYPTION_KEY)) {
		const { stateToken } = await createOAuthState(oauthReqInfo, c.env.OAUTH_KV);
		const { setCookie } = await bindStateToSession(stateToken);
		return redirectToLinkedIn(c.req.raw, c.env, stateToken, { "Set-Cookie": setCookie });
	}

	const { token: csrfToken, setCookie } = generateCSRFProtection();
	return renderApprovalDialog(c.req.raw, {
		client: await c.env.OAUTH_PROVIDER.lookupClient(clientId),
		csrfToken,
		server: {
			name: "postline",
			description:
				"Lets Claude draft, publish, edit and delete posts on your own LinkedIn profile using LinkedIn's official API. Nothing is published without your confirmation.",
			logo: "https://raw.githubusercontent.com/arooj1/postline-mcp/main/assets/logo.png",
		},
		setCookie,
		state: { oauthReqInfo },
	});
});

app.post("/authorize", async (c) => {
	try {
		const formData = await c.req.raw.formData();
		validateCSRFToken(formData, c.req.raw);

		const encodedState = formData.get("state");
		if (!encodedState || typeof encodedState !== "string") return c.text("Missing state", 400);

		let state: { oauthReqInfo?: AuthRequest };
		try {
			state = JSON.parse(atob(encodedState));
		} catch {
			return c.text("Invalid state", 400);
		}
		if (!state.oauthReqInfo?.clientId) return c.text("Invalid request", 400);

		const approvedCookie = await addApprovedClient(c.req.raw, state.oauthReqInfo.clientId, c.env.COOKIE_ENCRYPTION_KEY);
		const { stateToken } = await createOAuthState(state.oauthReqInfo, c.env.OAUTH_KV);
		const { setCookie: sessionCookie } = await bindStateToSession(stateToken);

		const headers = new Headers();
		headers.append("Set-Cookie", approvedCookie);
		headers.append("Set-Cookie", sessionCookie);
		return redirectToLinkedIn(c.req.raw, c.env, stateToken, Object.fromEntries(headers));
	} catch (error) {
		if (error instanceof OAuthError) return error.toResponse();
		console.error("POST /authorize failed");
		return c.text("Internal server error", 500);
	}
});

app.get("/callback", async (c) => {
	let oauthReqInfo: AuthRequest;
	let clearSessionCookie: string;
	try {
		const result = await validateOAuthState(c.req.raw, c.env.OAUTH_KV);
		oauthReqInfo = result.oauthReqInfo;
		clearSessionCookie = result.clearCookie;
	} catch (error) {
		if (error instanceof OAuthError) return error.toResponse();
		return c.text("Internal server error", 500);
	}
	if (!oauthReqInfo.clientId) return c.text("Invalid OAuth request data", 400);

	const linkedinError = c.req.query("error");
	if (linkedinError) {
		return htmlPage(
			"LinkedIn sign-in was cancelled",
			`LinkedIn returned: ${sanitizeText(c.req.query("error_description") ?? linkedinError)}`,
			400,
		);
	}

	const code = c.req.query("code");
	if (!code) return c.text("Missing code", 400);

	const token = await exchangeCode(code, new URL("/callback", c.req.url).href, c.env);
	if (!token) return htmlPage("Sign-in failed", "LinkedIn didn't issue an access token. Try connecting again.", 502);

	const me = await new LinkedInClient(token.accessToken).getUserInfo();

	const allowlist = parseAllowlist(c.env.ALLOWED_MEMBER_IDS);
	if (!allowlist.has(me.sub)) {
		const hint =
			allowlist.size === 0
				? `This postline server has no allowed members yet. If this is your deployment, run <code>npx wrangler secret put ALLOWED_MEMBER_IDS</code> and enter <code>${sanitizeText(me.sub)}</code>, then connect again.`
				: "This postline server is private to its owner. Deploy your own copy: https://github.com/arooj1/postline-mcp";
		return htmlPage("Not allowed", hint, 403);
	}

	const props: Props = {
		memberId: me.sub,
		name: me.name,
		accessToken: token.accessToken,
		expiresAt: Date.now() + token.expiresIn * 1000,
	};

	const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
		metadata: { label: me.name },
		props,
		request: oauthReqInfo,
		scope: oauthReqInfo.scope,
		userId: me.sub,
	});

	const headers = new Headers({ Location: redirectTo });
	if (clearSessionCookie) headers.set("Set-Cookie", clearSessionCookie);
	return new Response(null, { status: 302, headers });
});

// ---------- One-time history import (link created by the create_import_link tool) ----------

// Public website feed: the owner's public posts and articles as JSON, for their own website.
// Off (404) unless PUBLIC_FEED_MEMBER_ID is set. One KV read per request; see feed.ts.
app.get("/feed.json", async (c) => {
	const memberId = c.env.PUBLIC_FEED_MEMBER_ID?.trim();
	if (!memberId) return c.json({ error: "Not found." }, 404);
	let feed = await readFeed(c.env.OAUTH_KV, memberId);
	// Built once on the first request when none is stored yet (the feed was just turned on, so
	// existing posts show without waiting for the next one), and rebuilt once when an older
	// version stored it with a different post limit.
	if (!feed || feed.postLimit !== FEED_POST_LIMIT) {
		feed = (await new Store(c.env.OAUTH_KV, memberId, { publicFeedMemberId: memberId }).refreshFeed()) ?? feed;
	}
	return c.json(feed ?? { updatedAt: null, postLimit: FEED_POST_LIMIT, articles: [], posts: [] }, 200, {
		"Cache-Control": "public, max-age=300",
		"Access-Control-Allow-Origin": "*",
		"X-Content-Type-Options": "nosniff",
	});
});

// ---------- Instagram (optional; link created by the ig_connect_account tool) ----------

const igApp = (env: Env) =>
	env.INSTAGRAM_APP_ID?.trim() && env.INSTAGRAM_APP_SECRET?.trim() ? { appId: env.INSTAGRAM_APP_ID.trim(), appSecret: env.INSTAGRAM_APP_SECRET.trim() } : null;
const igRedirectUri = (env: Env) => `${new URL(env.MCP_RESOURCE).origin}/instagram/callback`;

app.get("/instagram/connect/:token", async (c) => {
	const app = igApp(c.env);
	const unified = unifiedApp(c.env);
	if (!app && !unified) return htmlPage("Instagram isn't set up", "This postline deployment has no Instagram app configured.", 404);
	const token = c.req.param("token");
	if (!(await readIgConnectTicket(c.env.OAUTH_KV, token))) {
		return htmlPage("Link expired", "This sign-in link has expired or was already used. Ask Claude for a new one (ig_connect_account).", 410);
	}
	const location = app
		? igAuthorizeUrl(app, igRedirectUri(c.env), token)
		: unifiedAuthorizeUrl(unified!, unified!.configId, fbRedirectUri(c.env), token, c.env.FACEBOOK_VERSION || undefined);
	return new Response(null, { status: 302, headers: { location, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
});

app.get("/instagram/callback", async (c) => {
	const app = igApp(c.env);
	if (!app) return htmlPage("Instagram isn't set up", "This postline deployment has no Instagram app configured.", 404);
	const state = c.req.query("state") ?? "";
	const ticket = await readIgConnectTicket(c.env.OAUTH_KV, state);
	if (!ticket) return htmlPage("Link expired", "This sign-in took too long or the link was already used. Ask Claude for a new one (ig_connect_account).", 410);
	if (c.req.query("error")) {
		await consumeIgConnectTicket(c.env.OAUTH_KV, state);
		return htmlPage("Not connected", "Instagram sign-in was cancelled. Nothing was connected.", 400);
	}
	const code = c.req.query("code");
	if (!code) return htmlPage("Not connected", "Instagram didn't send a sign-in code. Try the link again.", 400);
	try {
		const now = Date.now();
		const token = await igExchangeCode(app, code, igRedirectUri(c.env));
		const profile = await new InstagramClient(token.accessToken, c.env.INSTAGRAM_VERSION || undefined).getMe();
		await new IgStore(c.env.OAUTH_KV, ticket.memberId, c.env.COOKIE_ENCRYPTION_KEY).saveAccount({
			igUserId: profile.userId,
			username: profile.username,
			accountType: profile.accountType,
			accessToken: token.accessToken,
			expiresAt: token.expiresAt,
			issuedAt: now,
		});
		await consumeIgConnectTicket(c.env.OAUTH_KV, state);
		return htmlPage(
			"Instagram connected",
			`postline can now post to <strong>@${sanitizeText(profile.username)}</strong>, only after you approve each post in Claude. You can close this page.`,
			200,
		);
	} catch (err) {
		console.error(`Instagram sign-in failed: ${err instanceof Error ? err.message : "unknown"}`);
		return htmlPage("Not connected", sanitizeText(err instanceof Error ? err.message : "Instagram sign-in failed."), 502);
	}
});

// ---------- Peer research (optional; link created by the peer_research_connect tool) ----------

const fbApp = (env: Env) =>
	env.FACEBOOK_APP_ID?.trim() && env.FACEBOOK_APP_SECRET?.trim() ? { appId: env.FACEBOOK_APP_ID.trim(), appSecret: env.FACEBOOK_APP_SECRET.trim() } : null;
const fbRedirectUri = (env: Env) => `${new URL(env.MCP_RESOURCE).origin}/facebook/callback`;
/** Unified login is used for Instagram only when the older Instagram Login isn't set up. */
const unifiedApp = (env: Env) => {
	const fb = fbApp(env);
	const configId = env.FACEBOOK_LOGIN_CONFIG_ID?.trim();
	return fb && configId && !igApp(env) ? { ...fb, configId } : null;
};

app.get("/facebook/connect/:token", async (c) => {
	const app = fbApp(c.env);
	if (!app) return htmlPage("Peer research isn't set up", "This postline deployment has no Facebook app configured.", 404);
	const token = c.req.param("token");
	if (!(await readFbConnectTicket(c.env.OAUTH_KV, token))) {
		return htmlPage("Link expired", "This sign-in link has expired or was already used. Ask Claude for a new one (peer_research_connect).", 410);
	}
	const researchConfig = c.env.FACEBOOK_RESEARCH_CONFIG_ID?.trim();
	const version = c.env.FACEBOOK_VERSION || undefined;
	const location = researchConfig
		? unifiedAuthorizeUrl(app, researchConfig, fbRedirectUri(c.env), token, version)
		: fbAuthorizeUrl(app, fbRedirectUri(c.env), token, version);
	return new Response(null, { status: 302, headers: { location, "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
});

app.get("/facebook/callback", async (c) => {
	const app = fbApp(c.env);
	if (!app) return htmlPage("Peer research isn't set up", "This postline deployment has no Facebook app configured.", 404);
	const state = c.req.query("state") ?? "";
	// Unified login for Instagram comes back here too; its link was made by ig_connect_account.
	const unified = unifiedApp(c.env);
	const igTicket = unified ? await readIgConnectTicket(c.env.OAUTH_KV, state) : null;
	if (unified && igTicket) {
		if (c.req.query("error")) {
			await consumeIgConnectTicket(c.env.OAUTH_KV, state);
			return htmlPage("Not connected", "The sign-in was cancelled. Nothing was connected.", 400);
		}
		const code = c.req.query("code");
		if (!code) return htmlPage("Not connected", "Meta didn't send a sign-in code. Try the link again.", 400);
		try {
			const version = c.env.FACEBOOK_VERSION || undefined;
			const now = Date.now();
			const { accessToken, info } = await unifiedExchangeCode(unified, code, fbRedirectUri(c.env), undefined, version, now);
			const { accounts, tried } = await unifiedInstagramAccounts(accessToken, info, undefined, version);
			if (accounts.length === 0) {
				console.error(`Unified login found no Instagram account (${tried.join("; ")}; token type ${info.type})`);
				return htmlPage(
					"No Instagram account shared",
					`The sign-in worked, but Meta didn't share an Instagram professional account with postline. Use a new link from Claude and, when Meta asks, tick the Instagram account (and the Page if offered). What was checked: ${sanitizeText(tried.join("; "))}.`,
					400,
				);
			}
			const s = new IgStore(c.env.OAUTH_KV, igTicket.memberId, c.env.COOKIE_ENCRYPTION_KEY);
			for (const a of accounts) {
				await s.saveAccount({ igUserId: a.igUserId, username: a.username, accessToken, expiresAt: info.expiresAt, issuedAt: now, host: "facebook" });
			}
			await consumeIgConnectTicket(c.env.OAUTH_KV, state);
			const names = accounts.map((a) => `<strong>@${sanitizeText(a.username)}</strong>`).join(", ");
			return htmlPage(
				"Instagram connected",
				`postline can now post to ${names}, only after you approve each post in Claude, and read other businesses' public posts for peer research. ${
					info.expiresAt >= NO_EXPIRY ? "This business sign-in doesn't expire; remove it any time in Meta's business settings." : ""
				} You can close this page.`,
				200,
			);
		} catch (err) {
			console.error(`Unified sign-in failed: ${err instanceof Error ? err.message : "unknown"}`);
			return htmlPage("Not connected", sanitizeText(err instanceof Error ? err.message : "Sign-in failed."), 502);
		}
	}
	const ticket = await readFbConnectTicket(c.env.OAUTH_KV, state);
	if (!ticket) return htmlPage("Link expired", "This sign-in took too long or the link was already used. Ask Claude for a new one (peer_research_connect).", 410);
	if (c.req.query("error")) {
		await consumeFbConnectTicket(c.env.OAUTH_KV, state);
		return htmlPage("Not connected", "Facebook sign-in was cancelled. Nothing was connected.", 400);
	}
	const code = c.req.query("code");
	if (!code) return htmlPage("Not connected", "Facebook didn't send a sign-in code. Try the link again.", 400);
	try {
		const version = c.env.FACEBOOK_VERSION || undefined;
		const user = await fbExchangeCode(app, code, fbRedirectUri(c.env), undefined, version);
		const pages = await fbLinkedPages(user.accessToken, undefined, version);
		if (pages.length === 0) {
			return htmlPage(
				"No linked Instagram account",
				"None of the Facebook Pages you manage has an Instagram Business or Creator account linked, or the Page wasn't selected during sign-in. Link the Instagram account to the Page (Page settings, Linked accounts), then use a new link from Claude.",
				400,
			);
		}
		// Prefer a Page whose Instagram account is already connected for posting.
		const connected = new Set((await new IgStore(c.env.OAUTH_KV, ticket.memberId, c.env.COOKIE_ENCRYPTION_KEY).listAccounts()).map((a) => a.igUserId));
		const page = pages.find((p) => connected.has(p.igUserId)) ?? pages[0];
		await saveResearchLink(c.env.OAUTH_KV, ticket.memberId, c.env.COOKIE_ENCRYPTION_KEY, {
			igUserId: page.igUserId,
			igUsername: page.igUsername,
			pageName: page.pageName,
			userToken: user.accessToken,
			pageToken: page.pageToken,
			userTokenExpiresAt: user.expiresAt,
		});
		await consumeFbConnectTicket(c.env.OAUTH_KV, state);
		return htmlPage(
			"Peer research connected",
			`postline can now read other Instagram Business and Creator accounts' public posts, through your Page <strong>${sanitizeText(page.pageName)}</strong>${page.igUsername ? ` (@${sanitizeText(page.igUsername)})` : ""}. It never posts to Facebook. You can close this page.`,
			200,
		);
	} catch (err) {
		console.error(`Facebook sign-in failed: ${err instanceof Error ? err.message : "unknown"}`);
		return htmlPage("Not connected", sanitizeText(err instanceof Error ? err.message : "Facebook sign-in failed."), 502);
	}
});

// Images for Instagram to download while a post is being published. Random, unguessable
// addresses that are deleted as soon as the post is published (and expire after an hour anyway).
app.get("/ig-media/:file", async (c) => {
	const m = c.req.param("file").match(/^([A-Za-z0-9_-]{20,64})\.jpg$/);
	const bytes = m ? await readPublicMedia(c.env.OAUTH_KV, m[1]) : null;
	if (!bytes) return c.text("Not found.", 404);
	return new Response(bytes, {
		headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" },
	});
});

app.get("/import/:token", async (c) => {
	const ticket = await readImportTicket(c.env.OAUTH_KV, c.req.param("token"));
	const html = ticket ? renderImportPage() : renderImportExpired();
	return new Response(html, { status: ticket ? 200 : 410, headers: IMPORT_PAGE_HEADERS });
});

app.post("/import/:token", async (c) => {
	const token = c.req.param("token");
	const ticket = await readImportTicket(c.env.OAUTH_KV, token);
	if (!ticket) return c.json({ error: "This import link has expired or was already used. Ask Claude for a new one." }, 410);

	// Same-origin only: the page posts to itself.
	const origin = c.req.header("Origin");
	if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Cross-site upload refused." }, 403);
	if (!(c.req.header("Content-Type") ?? "").startsWith("application/json")) return c.json({ error: "Expected JSON." }, 415);
	const length = Number(c.req.header("Content-Length") ?? 0);
	if (length > IMPORT_LIMITS.maxBodyBytes) return c.json({ error: "That history is too large to import." }, 413);

	let posts;
	try {
		const body = (await c.req.json()) as { posts?: unknown };
		posts = sanitizeImportedPosts(body.posts);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "Invalid upload." }, 400);
	}
	if (posts.length === 0) return c.json({ error: "No valid posts in the upload." }, 400);

	await new Store(c.env.OAUTH_KV, ticket.memberId, { publicFeedMemberId: c.env.PUBLIC_FEED_MEMBER_ID }).saveHistory(posts);
	await consumeImportTicket(c.env.OAUTH_KV, token);
	return c.json({
		imported: posts.length,
		from: posts[posts.length - 1].date.slice(0, 10),
		to: posts[0].date.slice(0, 10),
	});
});

// ---------- One-time carousel PDF upload (link created by the create_pdf_upload_link tool) ----------

app.get("/upload/:token", async (c) => {
	const ticket = await readPdfUploadTicket(c.env.OAUTH_KV, c.req.param("token"));
	const html = ticket ? renderPdfUploadPage() : renderPdfUploadExpired();
	return new Response(html, { status: ticket ? 200 : 410, headers: IMPORT_PAGE_HEADERS });
});

app.post("/upload/:token", async (c) => {
	const token = c.req.param("token");
	const ticket = await readPdfUploadTicket(c.env.OAUTH_KV, token);
	if (!ticket) return c.json({ error: "This upload link has expired or was already used. Ask Claude for a new one." }, 410);

	const origin = c.req.header("Origin");
	if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Cross-site upload refused." }, 403);
	if (!(c.req.header("Content-Type") ?? "").startsWith("application/pdf")) return c.json({ error: "Expected a PDF." }, 415);
	const length = Number(c.req.header("Content-Length") ?? 0);
	if (length > MAX_PDF_BYTES) return c.json({ error: "That PDF is larger than 20 MB." }, 413);

	let bytes: ArrayBuffer;
	try {
		bytes = checkPdf(await c.req.arrayBuffer());
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "Invalid upload." }, 400);
	}
	const fileName = cleanFileName(c.req.header("X-File-Name"));
	const uploadId = await new Store(c.env.OAUTH_KV, ticket.memberId).saveDocument(bytes, fileName);
	await consumePdfUploadTicket(c.env.OAUTH_KV, token);
	return c.json({ upload_id: uploadId, file_name: fileName, size: bytes.byteLength });
});

// ---------- Image upload (link created by the create_image_upload_link tool; up to 20 images) ----------

app.get("/upload-image/:token", async (c) => {
	const ticket = await readImageUploadTicket(c.env.OAUTH_KV, c.req.param("token"));
	const html = ticket ? renderImageUploadPage() : renderImageUploadExpired();
	return new Response(html, { status: ticket ? 200 : 410, headers: IMPORT_PAGE_HEADERS });
});

app.post("/upload-image/:token", async (c) => {
	const token = c.req.param("token");
	const ticket = await readImageUploadTicket(c.env.OAUTH_KV, token);
	if (!ticket) return c.json({ error: "This upload link has expired or was used up. Ask Claude for a new one." }, 410);

	const origin = c.req.header("Origin");
	if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: "Cross-site upload refused." }, 403);
	const length = Number(c.req.header("Content-Length") ?? 0);
	if (length > MAX_IMAGE_BYTES) return c.json({ error: "That image is larger than 8 MB." }, 413);

	let bytes: ArrayBuffer;
	let contentType: string;
	try {
		bytes = await c.req.arrayBuffer();
		// The type comes from the file's own signature, not the browser's header.
		contentType = checkImage(bytes);
	} catch (err) {
		return c.json({ error: err instanceof Error ? err.message : "Invalid upload." }, 400);
	}
	const fileName = cleanFileName(c.req.header("X-File-Name"), "image");
	const uploadId = await new Store(c.env.OAUTH_KV, ticket.memberId).saveUploadedImage(bytes, fileName, contentType);
	await recordImageUpload(c.env.OAUTH_KV, token, ticket);
	return c.json({ upload_id: uploadId, file_name: fileName, size: bytes.byteLength });
});

/** Keeps an uploaded file's name readable and harmless (it is only ever shown back as text). */
export function cleanFileName(raw: string | undefined, fallback = "carousel.pdf"): string {
	let name = fallback;
	try {
		if (raw) name = decodeURIComponent(raw);
	} catch {
		// keep the default
	}
	name = name.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 120);
	return name || fallback;
}

function redirectToLinkedIn(request: Request, env: Env, stateToken: string, headers: Record<string, string> = {}) {
	const url = new URL(LINKEDIN_AUTHORIZE_URL);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", env.LINKEDIN_CLIENT_ID);
	url.searchParams.set("redirect_uri", new URL("/callback", request.url).href);
	url.searchParams.set("scope", LINKEDIN_SCOPES);
	url.searchParams.set("state", stateToken);
	return new Response(null, { status: 302, headers: { ...headers, location: url.href } });
}

export async function exchangeCode(
	code: string,
	redirectUri: string,
	env: Pick<Env, "LINKEDIN_CLIENT_ID" | "LINKEDIN_CLIENT_SECRET">,
	fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<{ accessToken: string; expiresIn: number } | null> {
	const res = await fetchImpl(LINKEDIN_TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri,
			client_id: env.LINKEDIN_CLIENT_ID,
			client_secret: env.LINKEDIN_CLIENT_SECRET,
		}).toString(),
	});
	if (!res.ok) {
		console.error(`LinkedIn token exchange failed: HTTP ${res.status}`);
		return null;
	}
	const data = (await res.json()) as { access_token?: string; expires_in?: number };
	if (!data.access_token) return null;
	return { accessToken: data.access_token, expiresIn: data.expires_in ?? 60 * 24 * 60 * 60 };
}

function htmlPage(title: string, bodyHtml: string, status: number): Response {
	const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${sanitizeText(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#1f2937;line-height:1.5}h1{font-size:1.4rem}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}</style>
</head><body><h1>${sanitizeText(title)}</h1><p>${bodyHtml}</p></body></html>`;
	return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export { app as LinkedInHandler };
