/**
 * Background automatic pull scheduler and window visibility resume handler.
 * Periodically pulls remote changes from Google Drive and refreshes when returning to Obsidian.
 * @module services/sync/auto-pull-service
 */

import type ObsidianGoogleDrive from '../../main';
import { TIMINGS } from '../../constants';
import { checkConnection } from '../drive-client';
import { pull } from '../sync-pull';

/**
 * Coordinates periodic background pulls and app-resume pulls with anti-spam cooldowns.
 */
export class AutoPullController {
	private plugin: ObsidianGoogleDrive;
	private intervalId?: number;
	private lastAttemptAt = 0;
	private visibilityAttached = false;

	/**
	 * Creates a new AutoPullController bound to a plugin instance.
	 *
	 * @param plugin - Active plugin instance.
	 */
	constructor(plugin: ObsidianGoogleDrive) {
		this.plugin = plugin;
	}

	/**
	 * Starts or restarts the periodic background pull timer according to current settings.
	 */
	start(): void {
		this.stop();

		const minutes = this.plugin.settings.autoPullIntervalMinutes;
		if (!this.plugin.settings.refreshToken || typeof minutes !== 'number' || minutes <= 0) {
			return;
		}

		const intervalMs = Math.max(1, minutes) * 60_000;
		this.intervalId = window.setInterval(() => {
			void this.triggerSilentPull();
		}, intervalMs);
	}

	/**
	 * Stops the active periodic background pull timer, if any.
	 */
	stop(): void {
		if (this.intervalId === undefined) return;
		window.clearInterval(this.intervalId);
		this.intervalId = undefined;
	}

	/**
	 * Registers the document `visibilitychange` listener once via Obsidian's lifecycle helper.
	 */
	attachVisibilityListener(): void {
		if (this.visibilityAttached || typeof activeDocument === 'undefined') return;
		this.visibilityAttached = true;
		this.plugin.registerDomEvent(activeDocument, 'visibilitychange', () => {
			void this.handleVisibilityChange();
		});
	}

	/**
	 * Handles returning to the Obsidian window or mobile app by triggering a rate-limited silent pull.
	 *
	 * @returns Promise resolving to true when a pull ran and succeeded, false otherwise.
	 */
	async handleVisibilityChange(): Promise<boolean> {
		if (
			typeof activeDocument !== 'undefined' &&
			activeDocument.visibilityState !== 'visible'
		) {
			return false;
		}
		if (!this.plugin.settings.pullOnResume || !this.plugin.settings.refreshToken) {
			return false;
		}
		if (this.plugin.syncing) return false;

		const lastActivity = Math.max(
			this.lastAttemptAt,
			this.plugin.settings.lastSyncedAt || 0,
		);
		if (Date.now() - lastActivity < TIMINGS.RESUME_PULL_COOLDOWN_MS) {
			return false;
		}

		return this.triggerSilentPull();
	}

	/**
	 * Runs a silent background pull from Google Drive when connected and idle.
	 *
	 * @returns Promise resolving to true when the pull completed cleanly, false otherwise.
	 */
	async triggerSilentPull(): Promise<boolean> {
		if (!this.plugin.settings.refreshToken || this.plugin.syncing) {
			return false;
		}

		this.lastAttemptAt = Date.now();
		const connected = await checkConnection();
		if (!connected || this.plugin.syncing) {
			return false;
		}

		this.plugin.syncing = true;
		this.plugin.ribbonIcon?.addClass('spin');
		this.plugin.statusBar?.setStatus({ type: 'syncing', progress: 0 });
		try {
			const ok = await pull(this.plugin, true);
			if (ok) {
				return await this.plugin.endSync();
			}
			return false;
		} finally {
			if (this.plugin.syncing) this.plugin.abortSync();
		}
	}
}
