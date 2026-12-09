import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type CommandResult,
  type CommandRunner,
  runCommand,
} from './command-runner';
import {
  FileShortcutMarker,
  InMemoryShortcutMarker,
  SHORTCUT_MARKER_FILE,
} from './shortcut-marker';

type Recorded = { file: string; args: string[] };

function recorder(result: CommandResult): {
  run: CommandRunner;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];

  return {
    calls,
    run: (file, args) => {
      calls.push({ file, args });
      return Promise.resolve(result);
    },
  };
}

describe('FileShortcutMarker', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'shortcut-marker-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('remembers the shortcut in a hidden file beside the app', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });
    const path = join(directory, SHORTCUT_MARKER_FILE);
    const marker = new FileShortcutMarker(path, run);

    expect(await marker.placed()).toBe(false);

    await marker.remember();

    expect(await marker.placed()).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(calls).toEqual([{ file: 'attrib.exe', args: ['+h', path] }]);
  });

  it('leaves the hidden file alone once it is there', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });
    const marker = new FileShortcutMarker(
      join(directory, SHORTCUT_MARKER_FILE),
      run,
    );

    await marker.remember();
    await marker.remember();

    expect(calls).toHaveLength(1);
  });
});

describe('InMemoryShortcutMarker', () => {
  it('remembers for this run only', async () => {
    const marker = new InMemoryShortcutMarker();

    expect(await marker.placed()).toBe(false);

    await marker.remember();

    expect(await marker.placed()).toBe(true);
  });
});

const onWindows = process.platform === 'win32' ? describe : describe.skip;

onWindows('FileShortcutMarker against Windows', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'shortcut-marker-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('hides the marker and can be asked twice', async () => {
    const path = join(directory, SHORTCUT_MARKER_FILE);
    const marker = new FileShortcutMarker(path);

    await marker.remember();
    await marker.remember();

    const hidden = await runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[IO.File]::GetAttributes('${path}').HasFlag([IO.FileAttributes]::Hidden)`,
    ]);

    expect(await marker.placed()).toBe(true);
    expect(hidden).toEqual({ stdout: 'True', status: 'ok' });
  }, 60_000);
});
