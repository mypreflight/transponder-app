import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandResult, CommandRunner } from './command-runner';
import {
  FileViewPreference,
  InMemoryViewPreference,
  SIMPLE_VIEW_MARKER_FILE,
} from './view-preference';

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

describe('FileViewPreference', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'view-preference-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('starts on the rich view', async () => {
    const preference = new FileViewPreference(
      join(directory, SIMPLE_VIEW_MARKER_FILE),
      recorder({ stdout: '', status: 'ok' }).run,
    );

    expect(await preference.read()).toBe('rich');
  });

  it('remembers the simple view in a hidden file beside the app', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });
    const path = join(directory, SIMPLE_VIEW_MARKER_FILE);
    const preference = new FileViewPreference(path, run);

    await preference.remember('simple');

    expect(await preference.read()).toBe('simple');
    expect(existsSync(path)).toBe(true);
    expect(calls).toEqual([{ file: 'attrib.exe', args: ['+h', path] }]);
  });

  it('never writes over the hidden file once it is there', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });
    const preference = new FileViewPreference(
      join(directory, SIMPLE_VIEW_MARKER_FILE),
      run,
    );

    await preference.remember('simple');
    await preference.remember('simple');

    expect(calls).toHaveLength(1);
  });

  it('goes back to the rich view by deleting the file', async () => {
    const path = join(directory, SIMPLE_VIEW_MARKER_FILE);
    const preference = new FileViewPreference(
      path,
      recorder({ stdout: '', status: 'ok' }).run,
    );

    await preference.remember('simple');
    await preference.remember('rich');

    expect(existsSync(path)).toBe(false);
    expect(await preference.read()).toBe('rich');
  });

  it('keeps the simple view when Windows will not hide the file', async () => {
    const preference = new FileViewPreference(
      join(directory, SIMPLE_VIEW_MARKER_FILE),
      recorder({ stdout: '', status: 'failed' }).run,
    );

    await preference.remember('simple');

    expect(await preference.read()).toBe('simple');
  });
});

describe('InMemoryViewPreference', () => {
  it('remembers the view for this run only', async () => {
    const preference = new InMemoryViewPreference();

    expect(await preference.read()).toBe('rich');

    await preference.remember('simple');

    expect(await preference.read()).toBe('simple');
  });
});
