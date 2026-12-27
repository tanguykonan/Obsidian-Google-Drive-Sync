/**
 * OAuth 2.0 access token refresh service with single-flight deduplication.
 * @module services/auth/token-refresh
 */

import { Notice, requestUrl } from 'obsidian';
import type ObsidianGoogleDrive from '../../main';
import type { AccessTokenState } from '../../types';
import { AUTH_CONFIG, ENDPOINTS } from '../../constants';

/**
 * Refresh exchange currently running for a plugin instance.
 *
 * Every Drive request checks the access token expiry on its own, and sync uploads run in
 * batches of ten parallel requests. Without a shared promise each of those requests hit
 * Google's token endpoint with the same refresh token on expiry: the exchanges race, some
 * of them are rejected as replayed, and the vault ends up with a mix of stale and fresh
 * access tokens. Storing the promise per plugin means the whole batch waits for a single
 * exchange, and a failed exchange is not retried ten times either.
 */
const tokenRefreshes = new WeakMap<
	ObsidianGoogleDrive,
	Promise<AccessTokenState | undefined>
>();

/**
 * Refresh token value that already produced a "rejected" notice for a plugin instance.
 *
 * The notice used to be shown again by every request, so a vault that lost access to its
 * Google account was buried under permanent notices.
 */
const rejectedTokenNotices = new WeakMap<ObsidianGoogleDrive, string>();

/**
 * Refreshes the OAuth 2.0 access token using the stored refresh token.
 * Exchanges directly with Google's token endpoint without intermediate proxies.
 *
 * Calls that target the stored refresh token are deduplicated per plugin instance, so a
 * batch of parallel Drive requests performs a single token exchange instead of one per
 * request.
 *
 * @param t - Plugin instance.
 * @param refreshToken - Optional explicit refresh token override (never deduplicated, since
 * the caller is validating a token that is not the stored one yet).
 * @returns Updated access token state or undefined on failure.
 */
export const refreshAccessToken = async (
	t: ObsidianGoogleDrive,
	refreshToken?: string,
): Promise<AccessTokenState | undefined> => {
	if (refreshToken?.trim()) return performTokenRefresh(t, refreshToken.trim());

	const pending = tokenRefreshes.get(t);
	if (pending) return pending;

	const refresh = performTokenRefresh(t, t.settings.refreshToken).finally(() => {
		if (tokenRefreshes.get(t) === refresh) tokenRefreshes.delete(t);
	});
	tokenRefreshes.set(t, refresh);
	return refresh;
};

/**
 * Performs the actual refresh token exchange with Google.
 *
 * @param t - Plugin instance.
 * @param token - Refresh token to exchange.
 * @returns Updated access token state or undefined on failure.
 */
const performTokenRefresh = async (
	t: ObsidianGoogleDrive,
	token: string,
): Promise<AccessTokenState | undefined> => {
	try {
		const clientId = t.settings.clientId.trim() || AUTH_CONFIG.DEFAULT_CLIENT_ID;

		const params: Record<string, string> = {
			client_id: clientId,
		};
		const clientSecret =
			t.settings.clientSecret.trim() ||
			(clientId === AUTH_CONFIG.DEFAULT_CLIENT_ID
				? AUTH_CONFIG.DEFAULT_CLIENT_SECRET
				: '');
		if (clientSecret) {
			params.client_secret = clientSecret;
		}
		params.grant_type = 'refresh_token';
		params.refresh_token = token;

		const bodyParams = new URLSearchParams(params);

		const response = await requestUrl({
			url: ENDPOINTS.GOOGLE_OAUTH_TOKEN,
			method: 'POST',
			contentType: 'application/x-www-form-urlencoded',
			body: bodyParams.toString(),
			throw: false,
		});

		if ([400, 401, 403].includes(response.status)) {
			console.error(
				`Refresh token rejected (HTTP ${response.status}): ${response.text}`,
			);
			// Shown once per rejected token: the request loop retries on every sync, and a
			// permanent notice per attempt made the plugin unusable until the user noticed
			// what the pile of notices was about.
			if (rejectedTokenNotices.get(t) !== token) {
				rejectedTokenNotices.set(t, token);
				new Notice(
					'Your refresh token was rejected. Please add a new refresh token and try again.',
					0,
				);
			}
			return undefined;
		}

		if (response.status < 200 || response.status >= 300) {
			new Notice(
				`Could not refresh your access token (HTTP ${response.status}). Your refresh token was kept; please try again.`,
			);
			return undefined;
		}

		const { expires_in, access_token } = response.json as {
			expires_in: number;
			access_token: string;
		};

		t.accessToken = {
			token: access_token,
			expiresAt: Date.now() + expires_in * 1000,
		};
		rejectedTokenNotices.delete(t);
		return t.accessToken;
	} catch {
		new Notice(
			'Could not refresh your access token. Your refresh token was kept; check your connection and try again.',
		);
		return undefined;
	}
};
