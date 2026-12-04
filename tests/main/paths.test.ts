import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ packaged: false, portableDir: null as string | null }));

vi.mock('electron', () => ({
  app: { get isPackaged() { return state.packaged; }, getPath: () => resolve('app-data') },
}));
vi.mock('../../src/main/portable', () => ({ portableDataDir: () => state.portableDir }));
vi.mock('../../src/main/diagnostics', () => ({ writeDiagnostic: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  state.packaged = false;
  state.portableDir = null;
  vi.stubEnv('LOLPING_TEST_SETTINGS', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('settings directory', () => {
  it('uses an isolated settings folder in a development regression run', async () => {
    vi.stubEnv('LOLPING_TEST_SETTINGS', 'test-settings');
    const { settingsDir } = await import('../../src/main/paths');
    expect(settingsDir()).toBe(resolve('test-settings'));
  });

  it('uses the normal application-data folder in development by default', async () => {
    const { settingsDir } = await import('../../src/main/paths');
    expect(settingsDir()).toBe(join(resolve('app-data'), 'lolPing'));
  });

  it('ignores a development override in an installed build', async () => {
    state.packaged = true;
    vi.stubEnv('LOLPING_TEST_SETTINGS', 'test-settings');
    const { settingsDir } = await import('../../src/main/paths');
    expect(settingsDir()).toBe(join(resolve('app-data'), 'lolPing'));
  });

  it('keeps a portable build in its own data folder even with a development override', async () => {
    state.packaged = true;
    state.portableDir = resolve('portable', 'data');
    vi.stubEnv('LOLPING_TEST_SETTINGS', 'test-settings');
    const { settingsDir, IS_PORTABLE } = await import('../../src/main/paths');
    expect(IS_PORTABLE).toBe(true);
    expect(settingsDir()).toBe(state.portableDir);
  });
});
