// Optional secrets, so they aren't in the generated wrangler types.
interface OptionalSecrets {
	// Comma-separated LinkedIn member IDs allowed to connect. Unset means nobody can.
	ALLOWED_MEMBER_IDS?: string;
	// The one LinkedIn member ID whose public website feed is served at /feed.json.
	// Unset means the feed is off.
	PUBLIC_FEED_MEMBER_ID?: string;
	// Optional Instagram publishing: the Meta app's Instagram app ID and secret. Unset means the
	// Instagram tools say Instagram isn't set up.
	INSTAGRAM_APP_ID?: string;
	INSTAGRAM_APP_SECRET?: string;
	// Instagram Graph API version, e.g. v26.0. Unset uses the default in src/instagram.ts.
	INSTAGRAM_VERSION?: string;
	// Optional peer research: the Meta app ID and secret (Facebook Login for Business), used only to
	// read other Instagram professional accounts' public posts. Unset means peer research is off.
	FACEBOOK_APP_ID?: string;
	FACEBOOK_APP_SECRET?: string;
	// Unified login for Instagram (Meta apps made since 2026 offer only this): the Configuration ID
	// made under the Instagram use case. With the two FACEBOOK_ values above it turns on Instagram
	// publishing and peer research through one sign-in. Ignored when INSTAGRAM_APP_ID is set.
	FACEBOOK_LOGIN_CONFIG_ID?: string;
	// Peer research on newer Meta apps: a second Facebook Login for Business configuration with a
	// *user* access token (instagram_basic, instagram_manage_insights, pages_show_list, pages_read_engagement,
	// business_management). Business Discovery refuses unified login's system-user token.
	FACEBOOK_RESEARCH_CONFIG_ID?: string;
	// Graph API version for Facebook Login, e.g. v25.0. Unset uses the default in src/facebook.ts.
	FACEBOOK_VERSION?: string;
}
interface Env extends OptionalSecrets {}
declare namespace Cloudflare {
	interface Env extends OptionalSecrets {}
}
