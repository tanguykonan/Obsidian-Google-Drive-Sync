/**
 * Network layer for Google Drive API interactions using Obsidian's requestUrl.
 * @module services/drive-agent
 */

import { Notice, requestUrl, type RequestUrlResponse } from 'obsidian';
import type ObsidianGoogleDrive from '../main';
import type { DriveResponse, RequestOptions } from '../types';
import { executeWithRetry } from '../utils/backoff';
import { DEFAULT_RETRY_CONFIG, ENDPOINTS, TIMINGS } from '../constants';
import { refreshAccessToken } from './auth/token-refresh';

export { refreshAccessToken };

/**
 * Return shape of a Drive HTTP method call exposing lazy body readers and promise semantics.
 */
export interface DriveRequestPromise extends PromiseLike<DriveResponse> {
	arrayBuffer: () => Promise<ArrayBuffer>;
	json: <T>() => Promise<T>;
	text: () => Promise<string>;
}

/**
 * Low-level HTTP transport client bound to a plugin instance.
 */
export interface DriveAgent {
	get: (path: string, options?: RequestOptions) => DriveRequestPromise;
	post: (path: string, options?: RequestOptions) => DriveRequestPromise;
	patch: (path: string, options?: RequestOptions) => DriveRequestPromise;
	delete: (path: string, options?: RequestOptions) => DriveRequestPromise;
}

/**
 * Serializes request options into an HTTP body payload and appropriate Content-Type header.
 *
 * @param options - Request options containing json, string, or binary data.
 * @returns Serialized body and optional content-type.
 */
export const serializeBody = async (
	options: RequestOptions,
): Promise<{ body?: string | ArrayBuffer; contentType?: string }> => {
	if (options.json !== undefined) {
		return {
			body: JSON.stringify(options.json),
			contentType: 'application/json',
		};
	}

	if (options.body === undefined || options.body === null) return {};
	if (typeof options.body === 'string') return { body: options.body };
	if (options.body instanceof ArrayBuffer) return { body: options.body };
	if (ArrayBuffer.isView(options.body)) {
		return {
			body: options.body.buffer.slice(
				options.body.byteOffset,
				options.body.byteOffset + options.body.byteLength,
			),
		};
	}

	const encoded = new Request('https://localhost', {
		method: 'POST',
		body: options.body,
	});
	return {
		body: await encoded.arrayBuffer(),
		contentType: encoded.headers.get('Content-Type') ?? undefined,
	};
};

/**
 * Wraps an Obsidian RequestUrlResponse into the standard DriveResponse contract.
 *
 * @param response - Raw response from requestUrl.
 * @returns Normalized DriveResponse object.
 */
export const toDriveResponse = (response: RequestUrlResponse): DriveResponse => ({
	ok: response.status >= 200 && response.status < 300,
	status: response.status,
	arrayBuffer: async () => response.arrayBuffer,
	json: async <T>() => response.json as T,
	text: async () => response.text,
});

let lastErrorNoticeTime = 0;
const ERROR_NOTICE_INTERVAL_MS = 3000;

/**
 * Extracts a concise, human-readable error description from an HTTP error response.
 * Prevents raw HTML documents or verbose JSON objects from spilling into user notices.
 *
 * @param status - HTTP response status code.
 * @param text - Raw response body string.
 * @returns Clean, user-friendly error description.
 */
export const formatErrorMessage = (status: number, text: string): string => {
	const trimmed = text.trim();
	if (!trimmed) {
		return `HTTP ${status}`;
	}

	// Extract title from HTML error pages returned by web servers
	if (trimmed.startsWith('<')) {
		const match = trimmed.match(/<title>([^<]+)<\/title>/i);
		const title = match ? match[1]?.trim() : '';
		return title ? `HTTP ${status} (${title})` : `HTTP ${status}`;
	}

	// Extract error message from Google API JSON response
	try {
		const parsed = JSON.parse(trimmed) as {
			error?: { message?: string; errors?: Array<{ message?: string }> };
		};
		const message = parsed.error?.message || parsed.error?.errors?.[0]?.message;
		if (message) {
			return message;
		}
	} catch {
		// Not JSON, fall back to plain text
	}

	return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
};

const notifyError = (message: string) => {
	const now = Date.now();
	if (now - lastErrorNoticeTime > ERROR_NOTICE_INTERVAL_MS) {
		lastErrorNoticeTime = now;
		new Notice(`Google Drive error: ${message}`);
	}
};

/**
 * Creates a configured network agent bound to the plugin instance.
 * Automatically injects authorization tokens and manages retry loops.
 *
 * @param t - Plugin instance.
 * @returns Client with get, post, patch, and delete HTTP methods.
 */
export const getDriveAgent = (t: ObsidianGoogleDrive): DriveAgent => {
	const send = (
		method: string,
		path: string,
		options: RequestOptions = {},
	): DriveRequestPromise => {
		const response = (async () => {
			if (
				t.accessToken.token &&
				t.accessToken.expiresAt - Date.now() < TIMINGS.TOKEN_EXPIRY_MARGIN_MS
			) {
				// Continuing with the expired token only produced a 401 that the retry loop
				// cannot recover from. Failing here keeps the error honest and stops the
				// remaining requests of the batch from hammering Google's token endpoint.
				if (!(await refreshAccessToken(t))) {
					throw new Error(
						'Google Drive authentication expired. Reconnect your Google account in settings.',
					);
				}
			}

			const { body, contentType } = await serializeBody(options);
			const headers = { ...options.headers };
			if (t.accessToken.token) {
				headers.Authorization = `Bearer ${t.accessToken.token}`;
			}

			const result = await executeWithRetry(
				async () => {
					const res = await requestUrl({
						url: new URL(path, ENDPOINTS.GOOGLE_DRIVE_API).toString(),
						method,
						headers,
						body,
						contentType,
						throw: false,
					});
					if (res.status === 429 || res.status === 503) {
						const retryErr = new Error(res.text) as Error & { status?: number };
						retryErr.status = res.status;
						throw retryErr;
					}
					return res;
				},
				DEFAULT_RETRY_CONFIG,
			);

			if (result.status < 200 || result.status >= 300) {
				const errorMessage = formatErrorMessage(result.status, result.text);
				notifyError(errorMessage);
				throw new Error(
					`Request failed with status ${result.status}: ${errorMessage}`,
				);
			}
			return toDriveResponse(result);
		})();

		return {
			arrayBuffer: () => response.then((res) => res.arrayBuffer()),
			json: <T>() => response.then((res) => res.json<T>()),
			text: () => response.then((res) => res.text()),
			then: response.then.bind(response),
		};
	};

	return {
		get: (path: string, options?: RequestOptions) => send('GET', path, options),
		post: (path: string, options?: RequestOptions) => send('POST', path, options),
		patch: (path: string, options?: RequestOptions) => send('PATCH', path, options),
		delete: (path: string, options?: RequestOptions) => send('DELETE', path, options),
	};
};
