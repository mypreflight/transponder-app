import {
  type DesktopShortcut,
  shortcutDescription,
} from '../domain/desktop-shortcut';
import { DesktopShortcutKeeper } from './desktop-shortcut';
import type {
  DesktopShortcuts,
  ShortcutMarker,
} from './ports/desktop-shortcut';

const RUNNING = 'C:\\Games\\Transponder\\mypreflight-transponder-1.8.0.exe';

class FakeShortcuts implements DesktopShortcuts {
  writes: { executable: string; version: string }[] = [];
  failure: Error | null = null;

  constructor(public shortcut: DesktopShortcut | null = null) {}

  read(): Promise<DesktopShortcut | null> {
    return this.failure === null
      ? Promise.resolve(this.shortcut)
      : Promise.reject(this.failure);
  }

  write(executable: string, version: string): Promise<void> {
    this.writes.push({ executable, version });
    this.shortcut = {
      target: executable,
      description: shortcutDescription(version),
      targetExists: true,
    };

    return Promise.resolve();
  }
}

class FakeMarker implements ShortcutMarker {
  constructor(public wasPlaced = false) {}

  placed(): Promise<boolean> {
    return Promise.resolve(this.wasPlaced);
  }

  remember(): Promise<void> {
    this.wasPlaced = true;

    return Promise.resolve();
  }
}

function logs(): {
  logger: { info: (m: string) => void; warn: (m: string) => void };
  lines: string[];
} {
  const lines: string[] = [];

  return {
    lines,
    logger: {
      info: (message) => lines.push(`info ${message}`),
      warn: (message) => lines.push(`warn ${message}`),
    },
  };
}

describe('DesktopShortcutKeeper', () => {
  it('places the shortcut once and remembers it did', async () => {
    const shortcuts = new FakeShortcuts();
    const marker = new FakeMarker();
    const { logger, lines } = logs();

    const change = await new DesktopShortcutKeeper(
      shortcuts,
      marker,
      logger,
    ).keep(RUNNING, '1.8.0');

    expect(change).toBe('create');
    expect(shortcuts.writes).toEqual([
      { executable: RUNNING, version: '1.8.0' },
    ]);
    expect(marker.wasPlaced).toBe(true);
    expect(lines).toEqual([
      'info put a MyPreflight Transponder shortcut on the desktop that opens v1.8.0',
    ]);
  });

  it('does not bring back a shortcut the pilot deleted', async () => {
    const shortcuts = new FakeShortcuts();
    const { logger, lines } = logs();

    const change = await new DesktopShortcutKeeper(
      shortcuts,
      new FakeMarker(true),
      logger,
    ).keep(RUNNING, '1.8.0');

    expect(change).toBe('none');
    expect(shortcuts.writes).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('points the shortcut at a newer version', async () => {
    const shortcuts = new FakeShortcuts({
      target: 'C:\\Games\\Transponder\\mypreflight-transponder.exe',
      description: shortcutDescription('1.7.0'),
      targetExists: true,
    });
    const { logger, lines } = logs();

    const change = await new DesktopShortcutKeeper(
      shortcuts,
      new FakeMarker(true),
      logger,
    ).keep(RUNNING, '1.8.0');

    expect(change).toBe('repoint');
    expect(shortcuts.writes).toEqual([
      { executable: RUNNING, version: '1.8.0' },
    ]);
    expect(lines).toEqual(['info the desktop shortcut now opens v1.8.0']);
  });

  it('logs a failure rather than stopping the app', async () => {
    const shortcuts = new FakeShortcuts();
    shortcuts.failure = new Error('PowerShell is not available');
    const { logger, lines } = logs();

    const change = await new DesktopShortcutKeeper(
      shortcuts,
      new FakeMarker(),
      logger,
    ).keep(RUNNING, '1.8.0');

    expect(change).toBe('none');
    expect(lines).toEqual([
      'warn could not update the desktop shortcut: PowerShell is not available',
    ]);
  });
});
