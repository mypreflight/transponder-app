import { execFile } from 'node:child_process';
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
  DpapiSecretStore,
  KeychainSecretStore,
  secretStoreFor,
} from './secret-store';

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

describe('KeychainSecretStore', () => {
  it('reads a secret out of the login keychain', async () => {
    const { run, calls } = recorder({ stdout: 'refresh-1', status: 'ok' });

    const value = await new KeychainSecretStore(run).read('session');

    expect(value).toBe('refresh-1');
    expect(calls[0]?.file).toBe('security');
    expect(calls[0]?.args).toContain('find-generic-password');
    expect(calls[0]?.args).toContain('flight-tracker-transponder:session');
  });

  it('reports nothing when the item is absent', async () => {
    const { run } = recorder({ stdout: '', status: 'failed' });

    expect(await new KeychainSecretStore(run).read('session')).toBeNull();
  });

  it('overwrites an existing item rather than duplicating it', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new KeychainSecretStore(run).write('session', 'refresh-2');

    expect(calls[0]?.args).toContain('-U');
    expect(calls[0]?.args).toContain('refresh-2');
  });
});

describe('DpapiSecretStore', () => {
  it('encrypts through PowerShell rather than a native binding', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new DpapiSecretStore('C:\\data', run).write('session', 'refresh-1');

    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.args.join(' ')).toContain('ConvertFrom-SecureString');
    expect(calls[0]?.args.join(' ')).toContain('C:\\data\\session.secret');
  });

  it('survives a folder name with an apostrophe in it', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new DpapiSecretStore("D:\\Ola's stick", run).write(
      'session',
      'refresh-1',
    );

    expect(calls[0]?.args.join(' ')).toContain(
      "'D:\\Ola''s stick\\session.secret'",
    );
  });

  it('reads the encrypted blob back', async () => {
    const { run } = recorder({ stdout: 'refresh-1', status: 'ok' });

    expect(await new DpapiSecretStore('C:\\data', run).read('session')).toBe(
      'refresh-1',
    );
  });

  it('reports nothing when the blob is missing', async () => {
    const { run } = recorder({ stdout: '', status: 'ok' });

    expect(
      await new DpapiSecretStore('C:\\data', run).read('session'),
    ).toBeNull();
  });

  it('hides the blob from the folder it sits in', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new DpapiSecretStore('C:\\data', run).write('session', 'refresh-1');

    expect(calls[0]?.args.join(' ')).toContain(
      "[IO.File]::SetAttributes($path, 'Hidden')",
    );
  });

  it('forces the hidden blob away on sign-out', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new DpapiSecretStore('C:\\data', run).clear('session');

    expect(calls[0]?.args.join(' ')).toContain(
      "Remove-Item 'C:\\data\\session.secret' -Force",
    );
  });
});

const onWindows = process.platform === 'win32' ? describe : describe.skip;

onWindows('DpapiSecretStore against Windows', () => {
  const POWERSHELL_TIMEOUT_MS = 60_000;
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'secret-store-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function isHidden(path: string): Promise<boolean> {
    const result = await runCommand('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[IO.File]::GetAttributes('${path}').HasFlag([IO.FileAttributes]::Hidden)`,
    ]);

    return result.stdout === 'True';
  }

  it(
    'keeps the session hidden and readable across a token refresh',
    async () => {
      const debugRun: CommandRunner = (file, args) =>
        new Promise((resolve) => {
          execFile(
            file,
            args,
            { windowsHide: true },
            (error, stdout, stderr) => {
              console.log(
                JSON.stringify({
                  command: args[args.length - 1],
                  error: error?.message ?? null,
                  stdout: stdout.toString(),
                  stderr: stderr.toString(),
                }),
              );
              resolve({
                stdout: stdout.toString().trim(),
                status: error === null ? 'ok' : 'failed',
              });
            },
          );
        });
      const store = new DpapiSecretStore(directory, debugRun);

      await store.write('session', 'refresh-1');

      console.log(
        JSON.stringify({
          exists: existsSync(join(directory, 'session.secret')),
          hidden: await isHidden(join(directory, 'session.secret')),
        }),
      );

      expect(await store.read('session')).toBe('refresh-1');

      await store.write('session', 'refresh-2');

      expect(await store.read('session')).toBe('refresh-2');
      expect(await isHidden(join(directory, 'session.secret'))).toBe(true);
    },
    POWERSHELL_TIMEOUT_MS,
  );

  it(
    'removes the hidden session on sign-out',
    async () => {
      const store = new DpapiSecretStore(directory);

      await store.write('session', 'refresh-1');
      await store.clear('session');

      expect(existsSync(join(directory, 'session.secret'))).toBe(false);
      expect(await store.read('session')).toBeNull();
    },
    POWERSHELL_TIMEOUT_MS,
  );
});

describe('secretStoreFor', () => {
  const { run } = recorder({ stdout: '', status: 'ok' });

  it('uses DPAPI on Windows', () => {
    expect(secretStoreFor('win32', 'C:\\data', run)).toBeInstanceOf(
      DpapiSecretStore,
    );
  });

  it('uses the keychain on macOS', () => {
    expect(secretStoreFor('darwin', '/tmp', run)).toBeInstanceOf(
      KeychainSecretStore,
    );
  });

  it('has nothing to offer elsewhere', () => {
    expect(secretStoreFor('linux', '/tmp', run)).toBeNull();
  });
});
