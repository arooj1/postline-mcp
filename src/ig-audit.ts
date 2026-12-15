/**
 * A pre-publish check of an Instagram caption and its images, shown in the draft preview.
 * Warnings only: it never blocks a post, the user decides.
 *
 * The checks are adapted from the "post audit" checklist in sergebulaev/instagram-skills
 * (MIT, Copyright (c) 2026 Sergey Bulaev; see THIRD_PARTY_NOTICES.md), keeping only the ones
 * a program can check reliably, plus two Instagram facts: links in captions aren't clickable,
 * and alt text is read by Instagram search.
 */

export interface AuditInput {
	caption: string;
	altTexts: string[];
}

export interface AuditResult {
	/** Things that usually hurt reach or read badly; fix before approving. */
	fix: string[];
	/** Worth a look; fine to keep if it is on purpose. */
	consider: string[];
	/** Facts about the caption, shown as a one-line summary. */
	summary: string;
}

const FOLD = 125;

const BAIT = /\b(comment (yes|below|done|["“]?\w+["”]? (below|if))|tag (\d+|two|three|a) friends?|double[- ]tap|like if you|follow for follow|f4f|l4l)\b/i;
const AI_OPENERS = /^(in today['’]s (fast[- ]paced )?world|let['’]s (talk about|dive in)|here['’]s the thing|real talk|not gonna lie|unpopular opinion:|ever wondered)/i;
const WEAK_ENDINGS = /(what do you think\??|thoughts\?|let that sink in\.?|agree\?)\s*(#[^\s]+\s*)*$/i;
const AI_WORDS = /\b(delve|elevate|game[- ]changer|unlock|unleash|seamless(ly)?|leverage|look no further|in the realm of|tapestry|testament to)\b/gi;
const LINK = /(https?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(com|pk|ca|net|org|co|io|shop|store)(\/\S*)?)/i;
const EMOJI = /\p{Extended_Pictographic}/gu;

export function auditCaption({ caption, altTexts }: AuditInput): AuditResult {
	const fix: string[] = [];
	const consider: string[] = [];
	const text = caption.trim();
	const lines = text.split(/\n/);
	const firstLine = lines[0] ?? "";
	const hashtags = text.match(/(^|\s)#[\p{L}\p{N}_]+/gu)?.map((h) => h.trim().toLowerCase()) ?? [];
	const words = text.replace(/#[\p{L}\p{N}_]+/gu, "").split(/\s+/).filter(Boolean).length;

	// The hook: what shows before "more".
	if (firstLine.length > FOLD) {
		fix.push(`The first line is ${firstLine.length} characters; only about ${FOLD} show before "more". Put the hook (what it is and why it matters) in the first ${FOLD}.`);
	}
	if (lines.length > 1 && /#[\p{L}\p{N}_]/u.test(firstLine)) {
		consider.push("A hashtag sits in the first line (the hook). Hashtags read better at the end.");
	}
	if (AI_OPENERS.test(firstLine)) fix.push(`The opening ("${firstLine.slice(0, 40)}…") is a stock opener. Start with the thing itself.`);

	// Hashtags.
	if (hashtags.length === 0) consider.push("No hashtags. 3 to 5 that describe the post help Instagram file it.");
	else if (hashtags.length > 5) fix.push(`${hashtags.length} hashtags. 3 to 5 well-chosen ones now do better than many; keep the most specific.`);
	const dupes = hashtags.filter((h, i) => hashtags.indexOf(h) !== i);
	if (dupes.length) fix.push(`Repeated hashtag: ${[...new Set(dupes)].join(", ")}.`);
	const lastLineIdx = lines.length - 1;
	const midSentence = lines.some((l, i) => i < lastLineIdx - 1 && /#[\p{L}\p{N}_]+\s+[\p{L}]{3,}/u.test(l) && !/^\s*(#[\p{L}\p{N}_]+\s*)+$/u.test(l));
	if (midSentence) consider.push("Hashtags inside sentences are harder to read; move them to the end.");

	// Reach suppressors and AI tells.
	if (BAIT.test(text)) fix.push('Engagement bait ("comment YES", "tag 3 friends", "double tap"): Instagram lowers the reach of these. Ask for a save or a send with a reason instead.');
	if (WEAK_ENDINGS.test(text)) consider.push('Ends on a generic question ("What do you think?"). A specific ask works better: save it, send it to someone, or open the link in bio.');
	const aiWords = [...new Set((text.match(AI_WORDS) ?? []).map((w) => w.toLowerCase()))];
	if (aiWords.length >= 2) fix.push(`Reads machine-written (${aiWords.join(", ")}). Use plain words.`);
	else if (aiWords.length === 1) consider.push(`"${aiWords[0]}" reads like marketing copy.`);
	const dashes = (text.match(/—/g) ?? []).length;
	if (dashes > Math.max(1, Math.ceil(words / 100))) consider.push(`${dashes} em dashes in ${words} words. More than about one per 100 words reads machine-written.`);
	const emoji = text.match(EMOJI)?.length ?? 0;
	if (emoji >= 4) consider.push(`${emoji} emoji. 0 to 3, placed on purpose, reads better.`);

	// Instagram facts.
	if (LINK.test(text)) {
		consider.push("Links in Instagram captions aren't clickable. Keep the written address if people should copy it, but the action is \"link in bio\" (or a link sticker in a story).");
	}
	altTexts.forEach((a, n) => {
		if (a.trim().length < 15) consider.push(`Alt text for image ${n + 1} is very short. One plain sentence describing what is in the picture also helps Instagram search.`);
	});

	const summary = `${text.length} characters · ${words} words · ${hashtags.length} hashtag(s) · ${emoji} emoji · first line ${firstLine.length}/${FOLD}`;
	return { fix, consider, summary };
}

export function formatAudit(r: AuditResult): string[] {
	const out = ["----- caption check -----", r.summary];
	if (!r.fix.length && !r.consider.length) out.push("No issues found.");
	if (r.fix.length) out.push("Fix before approving:", ...r.fix.map((f) => `  - ${f}`));
	if (r.consider.length) out.push("Worth a look:", ...r.consider.map((c) => `  - ${c}`));
	out.push("(Warnings only; nothing is blocked.)");
	return out;
}
