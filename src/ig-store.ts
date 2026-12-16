/**
 * KV records for Instagram. Every key starts with the LinkedIn member ID of the postline user,
 * so one person's Instagram accounts, drafts and posts never mix with another's.
 *
 *   igacct:<memberId>:<igUserId>   -> IgAccount (token encrypted, bound to that key)
 *   igconnect:<token>               -> memberId, one-time sign-in link (15 minutes)
 *   igdraft:<memberId>:<id>         -> IgDraft (24 hours)
 *   igsched:<memberId>:<id>         -> IgScheduledPost (metadata: publishAt, status)
 *   igmedia:<memberId>:<id>:<n>     -> frozen JPEG bytes of a scheduled post
 *   igpub:<token>                   -> JPEG served at /ig-media/<token>.jpg while Instagram fetches it (1 hour)
 *   igpost:<memberId>:<mediaId>     -> IgPostRecord (metadata: createdAt, preview)
 */

import { decryptToken, encryptToken } from "./crypto";
import type { ImageSource, ScheduleMeta, ScheduleStatus } from "./store";
import type { IgHost } from "./instagram";

export const IG_CONNECT_TTL_SECONDS = 15 * 60;
export const IG_PUBLIC_MEDIA_TTL_SECONDS = 60 * 60;
const DRAFT_TTL_SECONDS = 24 * 60 * 60;

export interface IgAccount {
	igUserId: string;
	username: string;
	accountType?: string;
	encryptedToken: string;
	tokenExpiresAt: number;
	/** When the current token was issued; Instagram refreshes only tokens at least 24 hours old. */
	tokenIssuedAt: number;
	connectedAt: string;
	/** Graph host the token works on; missing means "instagram" (accounts connected before 1.5.1). */
	host?: IgHost;
}

/** A feed post (photo or carousel) or a photo story. Missing means "post". */
export type IgKind = "post" | "story";

export interface IgDraft {
	id: string;
	kind?: IgKind;
	igUserId: string;
	username: string;
	caption: string;
	images: ImageSource[];
	collaborators: string[];
	createdAt: string;
}

export interface IgScheduledPost {
	id: string;
	kind?: IgKind;
	memberId: string;
	igUserId: string;
	username: string;
	publishAt: string;
	status: ScheduleStatus;
	claimedAt?: string;
	attempts: number;
	lastError?: string;
	caption: string;
	collaborators: string[];
	/** Alt text per frozen image; bytes under igmedia:<memberId>:<id>:<n>. */
	images: Array<{ altText: string }>;
	createdAt: string;
}

export interface IgPostRecord {
	mediaId: string;
	kind?: IgKind;
	igUserId: string;
	username: string;
	url?: string;
	caption: string;
	imageCount: number;
	collaborators: string[];
	createdAt: string;
}

const acctKey = (m: string, ig: string) => `igacct:${m}:${ig}`;
const draftKey = (m: string, id: string) => `igdraft:${m}:${id}`;
export const igSchedKey = (m: string, id: string) => `igsched:${m}:${id}`;
const mediaKey = (m: string, id: string, n: number) => `igmedia:${m}:${id}:${n}`;
const postKey = (m: string, id: string) => `igpost:${m}:${id}`;

function randomToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function createIgConnectTicket(kv: KVNamespace, memberId: string): Promise<string> {
	const token = randomToken();
	await kv.put(`igconnect:${token}`, JSON.stringify({ memberId, createdAt: new Date().toISOString() }), {
		expirationTtl: IG_CONNECT_TTL_SECONDS,
	});
	return token;
}

export async function readIgConnectTicket(kv: KVNamespace, token: string): Promise<{ memberId: string } | null> {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
	return kv.get(`igconnect:${token}`, "json");
}

export async function consumeIgConnectTicket(kv: KVNamespace, token: string): Promise<void> {
	await kv.delete(`igconnect:${token}`);
}

/** Puts a JPEG where Instagram can fetch it, and returns the random token in its address. */
export async function putPublicMedia(kv: KVNamespace, bytes: ArrayBuffer): Promise<string> {
	const token = randomToken();
	await kv.put(`igpub:${token}`, bytes, { expirationTtl: IG_PUBLIC_MEDIA_TTL_SECONDS });
	return token;
}

export async function readPublicMedia(kv: KVNamespace, token: string): Promise<ArrayBuffer | null> {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
	return kv.get(`igpub:${token}`, "arrayBuffer");
}

export async function deletePublicMedia(kv: KVNamespace, tokens: string[]): Promise<void> {
	await Promise.all(tokens.map((t) => kv.delete(`igpub:${t}`)));
}

export class IgStore {
	constructor(
		private readonly kv: KVNamespace,
		private readonly memberId: string,
		private readonly secret: string,
	) {
		if (!memberId) throw new Error("IgStore needs a member ID.");
	}

	// ---------- Accounts ----------

	async saveAccount(a: { igUserId: string; username: string; accountType?: string; accessToken: string; expiresAt: number; issuedAt: number; host?: IgHost }): Promise<IgAccount> {
		const key = acctKey(this.memberId, a.igUserId);
		const existing = await this.kv.get<IgAccount>(key, "json");
		const account: IgAccount = {
			igUserId: a.igUserId,
			username: a.username,
			accountType: a.accountType,
			encryptedToken: await encryptToken(this.secret, a.accessToken, key),
			tokenExpiresAt: a.expiresAt,
			tokenIssuedAt: a.issuedAt,
			connectedAt: existing?.connectedAt ?? new Date(a.issuedAt).toISOString(),
			host: a.host ?? "instagram",
		};
		await this.kv.put(key, JSON.stringify(account));
		return account;
	}

	async listAccounts(): Promise<IgAccount[]> {
		const prefix = `igacct:${this.memberId}:`;
		const out: IgAccount[] = [];
		let cursor: string | undefined;
		do {
			const page = await this.kv.list({ prefix, cursor });
			for (const k of page.keys) {
				const a = await this.kv.get<IgAccount>(k.name, "json");
				if (a) out.push(a);
			}
			cursor = page.list_complete ? undefined : page.cursor;
		} while (cursor);
		return out.sort((a, b) => a.username.localeCompare(b.username));
	}

	async getAccount(igUserId: string): Promise<IgAccount | null> {
		return this.kv.get<IgAccount>(acctKey(this.memberId, igUserId), "json");
	}

	async deleteAccount(igUserId: string): Promise<void> {
		await this.kv.delete(acctKey(this.memberId, igUserId));
	}

	async token(account: IgAccount): Promise<string> {
		return decryptToken(this.secret, account.encryptedToken, acctKey(this.memberId, account.igUserId));
	}

	/** Finds the account by username (with or without @), or the only one when none is named. */
	async resolveAccount(name?: string): Promise<IgAccount> {
		const accounts = await this.listAccounts();
		if (accounts.length === 0) throw new Error("No Instagram account is connected yet. Use ig_connect_account first.");
		if (!name) {
			if (accounts.length === 1) return accounts[0];
			throw new Error(`More than one Instagram account is connected (${accounts.map((a) => "@" + a.username).join(", ")}). Say which one with account.`);
		}
		const want = name.trim().replace(/^@/, "").toLowerCase();
		const found = accounts.find((a) => a.username.toLowerCase() === want || a.igUserId === want);
		if (!found) throw new Error(`@${want} isn't connected. Connected: ${accounts.map((a) => "@" + a.username).join(", ")}.`);
		return found;
	}

	// ---------- Drafts ----------

	async saveDraft(d: Omit<IgDraft, "id" | "createdAt">): Promise<IgDraft> {
		const full: IgDraft = { ...d, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
		await this.kv.put(draftKey(this.memberId, full.id), JSON.stringify(full), { expirationTtl: DRAFT_TTL_SECONDS });
		return full;
	}

	async getDraft(id: string): Promise<IgDraft | null> {
		return this.kv.get<IgDraft>(draftKey(this.memberId, id), "json");
	}

	async deleteDraft(id: string): Promise<void> {
		await this.kv.delete(draftKey(this.memberId, id));
	}

	// ---------- Scheduled ----------

	async saveScheduled(post: IgScheduledPost): Promise<void> {
		const meta: ScheduleMeta = { publishAt: post.publishAt, status: post.status };
		await this.kv.put(igSchedKey(this.memberId, post.id), JSON.stringify(post), { metadata: meta });
	}

	async getScheduled(id: string): Promise<IgScheduledPost | null> {
		return this.kv.get<IgScheduledPost>(igSchedKey(this.memberId, id), "json");
	}

	async listScheduled(): Promise<IgScheduledPost[]> {
		const prefix = `igsched:${this.memberId}:`;
		const ids: string[] = [];
		let cursor: string | undefined;
		do {
			const page = await this.kv.list({ prefix, cursor });
			for (const k of page.keys) ids.push(k.name.slice(prefix.length));
			cursor = page.list_complete ? undefined : page.cursor;
		} while (cursor);
		const posts = await Promise.all(ids.map((id) => this.getScheduled(id)));
		return posts.filter((p): p is IgScheduledPost => p !== null).sort((a, b) => a.publishAt.localeCompare(b.publishAt));
	}

	async saveMedia(id: string, n: number, bytes: ArrayBuffer): Promise<void> {
		await this.kv.put(mediaKey(this.memberId, id, n), bytes);
	}

	async getMedia(id: string, n: number): Promise<ArrayBuffer | null> {
		return this.kv.get(mediaKey(this.memberId, id, n), "arrayBuffer");
	}

	async deleteScheduled(post: Pick<IgScheduledPost, "id" | "images">): Promise<void> {
		await Promise.all([
			this.kv.delete(igSchedKey(this.memberId, post.id)),
			...(post.images ?? []).map((_, n) => this.kv.delete(mediaKey(this.memberId, post.id, n))),
		]);
	}

	// ---------- Published posts ----------

	async savePost(r: IgPostRecord): Promise<void> {
		await this.kv.put(postKey(this.memberId, r.mediaId), JSON.stringify(r), {
			metadata: { createdAt: r.createdAt, preview: `@${r.username}: ${r.caption.slice(0, 160)}` },
		});
	}

	async listPosts(limit: number): Promise<Array<{ mediaId: string; createdAt: string; preview: string }>> {
		const prefix = `igpost:${this.memberId}:`;
		const out: Array<{ mediaId: string; createdAt: string; preview: string }> = [];
		let cursor: string | undefined;
		do {
			const page = await this.kv.list<{ createdAt: string; preview: string }>({ prefix, cursor });
			for (const k of page.keys) out.push({ mediaId: k.name.slice(prefix.length), createdAt: k.metadata?.createdAt ?? "", preview: k.metadata?.preview ?? "" });
			cursor = page.list_complete ? undefined : page.cursor;
		} while (cursor);
		return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
	}

	async getPost(mediaId: string): Promise<IgPostRecord | null> {
		return this.kv.get<IgPostRecord>(postKey(this.memberId, mediaId), "json");
	}
}

// ---------- Peer research (Facebook Login, read-only) ----------
//   fbconnect:<token>   -> memberId, one-time sign-in link (15 minutes)
//   fbresearch:<memberId> -> ResearchLink (tokens encrypted, bound to that key)

export interface ResearchLink {
	/** The member's own Instagram account used to ask Instagram about others. */
	igUserId: string;
	igUsername?: string;
	pageName: string;
	encryptedUserToken: string;
	encryptedPageToken: string;
	userTokenExpiresAt: number;
	connectedAt: string;
}

const researchKey = (m: string) => `fbresearch:${m}`;

export async function createFbConnectTicket(kv: KVNamespace, memberId: string): Promise<string> {
	const token = randomToken();
	await kv.put(`fbconnect:${token}`, JSON.stringify({ memberId }), { expirationTtl: IG_CONNECT_TTL_SECONDS });
	return token;
}

export async function readFbConnectTicket(kv: KVNamespace, token: string): Promise<{ memberId: string } | null> {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
	return kv.get(`fbconnect:${token}`, "json");
}

export async function consumeFbConnectTicket(kv: KVNamespace, token: string): Promise<void> {
	await kv.delete(`fbconnect:${token}`);
}

export async function saveResearchLink(
	kv: KVNamespace,
	memberId: string,
	secret: string,
	r: { igUserId: string; igUsername?: string; pageName: string; userToken: string; pageToken: string; userTokenExpiresAt: number },
): Promise<void> {
	const key = researchKey(memberId);
	const link: ResearchLink = {
		igUserId: r.igUserId,
		igUsername: r.igUsername,
		pageName: r.pageName,
		encryptedUserToken: await encryptToken(secret, r.userToken, `${key}:user`),
		encryptedPageToken: await encryptToken(secret, r.pageToken, `${key}:page`),
		userTokenExpiresAt: r.userTokenExpiresAt,
		connectedAt: new Date().toISOString(),
	};
	await kv.put(key, JSON.stringify(link));
}

export async function readResearchLink(
	kv: KVNamespace,
	memberId: string,
	secret: string,
): Promise<(ResearchLink & { userToken: string; pageToken: string }) | null> {
	const key = researchKey(memberId);
	const link = await kv.get<ResearchLink>(key, "json");
	if (!link) return null;
	return {
		...link,
		userToken: await decryptToken(secret, link.encryptedUserToken, `${key}:user`),
		pageToken: await decryptToken(secret, link.encryptedPageToken, `${key}:page`),
	};
}
