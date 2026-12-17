import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const checkConnectionMock = vi.hoisted(() => vi.fn(async () => true));
const pullMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('../src/services/drive-client', () => ({
	checkConnection: checkConnectionMock,
}));

vi.mock('../src/services/sync-pull', () => ({
	pull: pullMock,
}));

import { AutoPullController } from '../src/services/sync/auto-pull-service';
import { TIMINGS } from '../src/constants';

const createMockPlugin = (overrides: Record<string, unknown> = {}) => {
	const plugin = {
		syncing: false,
		ribbonIcon: { addClass: vi.fn(), removeClass: vi.fn() },
		statusBar: { setStatus: vi.fn() },
		settings: {
			refreshToken: 'refresh-token',
			autoPullIntervalMinutes: 0,
			pullOnResume: false,
			lastSyncedAt: 0,
			...overrides,
		},
		registerDomEvent: vi.fn(),
		endSync: vi.fn(async () => {
			plugin.syncing = false;
			return true;
		}),
		abortSync: vi.fn(() => {
			plugin.syncing = false;
		}),
	};
	return plugin;
};

describe('AutoPullController', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
		checkConnectionMock.mockReset().mockResolvedValue(true);
		pullMock.mockReset().mockResolvedValue(true);
		vi.stubGlobal('window', {
			setInterval: globalThis.setInterval.bind(globalThis),
			clearInterval: globalThis.clearInterval.bind(globalThis),
		});
		vi.stubGlobal('activeDocument', {
			visibilityState: 'visible',
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('does not schedule periodic pulls when interval is 0 or disconnected', () => {
		const plugin = createMockPlugin({ autoPullIntervalMinutes: 0 });
		const controller = new AutoPullController(plugin as never);

		controller.start();
		vi.advanceTimersByTime(60 * 60_000);
		expect(pullMock).not.toHaveBeenCalled();

		plugin.settings.refreshToken = '';
		plugin.settings.autoPullIntervalMinutes = 5;
		controller.start();
		vi.advanceTimersByTime(10 * 60_000);
		expect(pullMock).not.toHaveBeenCalled();
	});

	it('runs silent pulls on the configured interval and stops cleanly', async () => {
		const plugin = createMockPlugin({ autoPullIntervalMinutes: 5 });
		const controller = new AutoPullController(plugin as never);

		controller.start();
		await vi.advanceTimersByTimeAsync(5 * 60_000);

		expect(pullMock).toHaveBeenCalledTimes(1);
		expect(pullMock).toHaveBeenCalledWith(plugin, true);
		expect(plugin.endSync).toHaveBeenCalledTimes(1);

		controller.stop();
		await vi.advanceTimersByTimeAsync(15 * 60_000);
		expect(pullMock).toHaveBeenCalledTimes(1);
	});

	it('pulls on window visibility resume while respecting the cooldown window', async () => {
		const now = Date.now();
		const plugin = createMockPlugin({
			pullOnResume: true,
			lastSyncedAt: now - TIMINGS.RESUME_PULL_COOLDOWN_MS - 1_000,
		});
		const controller = new AutoPullController(plugin as never);

		const ranFirst = await controller.handleVisibilityChange();
		expect(ranFirst).toBe(true);
		expect(pullMock).toHaveBeenCalledTimes(1);

		// Immediately returning again inside the cooldown must be skipped.
		const ranSecond = await controller.handleVisibilityChange();
		expect(ranSecond).toBe(false);
		expect(pullMock).toHaveBeenCalledTimes(1);

		// After the cooldown passes, returning triggers a fresh pull.
		vi.advanceTimersByTime(TIMINGS.RESUME_PULL_COOLDOWN_MS + 1_000);
		const ranThird = await controller.handleVisibilityChange();
		expect(ranThird).toBe(true);
		expect(pullMock).toHaveBeenCalledTimes(2);
	});

	it('skips visibility pull when pullOnResume is off or document is hidden', async () => {
		const plugin = createMockPlugin({ pullOnResume: false });
		const controller = new AutoPullController(plugin as never);

		expect(await controller.handleVisibilityChange()).toBe(false);
		expect(pullMock).not.toHaveBeenCalled();

		plugin.settings.pullOnResume = true;
		vi.stubGlobal('activeDocument', { visibilityState: 'hidden' });
		expect(await controller.handleVisibilityChange()).toBe(false);
		expect(pullMock).not.toHaveBeenCalled();
	});

	it('aborts cleanly if pull fails or when offline', async () => {
		const plugin = createMockPlugin();
		const controller = new AutoPullController(plugin as never);

		checkConnectionMock.mockResolvedValueOnce(false);
		expect(await controller.triggerSilentPull()).toBe(false);
		expect(pullMock).not.toHaveBeenCalled();

		pullMock.mockResolvedValueOnce(false);
		expect(await controller.triggerSilentPull()).toBe(false);
		expect(plugin.endSync).not.toHaveBeenCalled();
		expect(plugin.abortSync).toHaveBeenCalledTimes(1);
		expect(plugin.syncing).toBe(false);
	});
});
