import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type CommandResult,
  type CommandRunner,
  runCommand,
} from './command-runner';
import { WindowsDesktopShortcuts } from './desktop-shortcut';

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

function script(calls: Recorded[]): string {
  return calls[0]?.args.at(-1) ?? '';
}

function base64(text: string): string {
  return Buffer.from(text, 'utf-8').toString('base64');
}

const RUNNING = 'C:\\Games\\Transponder\\mypreflight-transponder-1.8.0.exe';

describe('WindowsDesktopShortcuts', () => {
  it('reads where the shortcut points and which version it opens', async () => {
    const { run } = recorder({
      stdout: base64(`${RUNNING}\nMyPreflight Transponder v1.8.0`),
      status: 'ok',
    });

    const shortcut = await new WindowsDesktopShortcuts(
      null,
      run,
      (path) => path === RUNNING,
    ).read();

    expect(shortcut).toEqual({
      target: RUNNING,
      description: 'MyPreflight Transponder v1.8.0',
      targetExists: true,
    });
  });

  it('reads a shortcut with no target and no description as not ours', async () => {
    const { run } = recorder({ stdout: base64('\n'), status: 'ok' });

    expect(await new WindowsDesktopShortcuts(null, run).read()).toEqual({
      target: '',
      description: '',
      targetExists: false,
    });
  });

  it('reports no shortcut when the desktop has none', async () => {
    const { run } = recorder({ stdout: '', status: 'ok' });

    expect(await new WindowsDesktopShortcuts(null, run).read()).toBeNull();
  });

  it('fails loudly when PowerShell does', async () => {
    const { run } = recorder({ stdout: '', status: 'failed' });

    await expect(new WindowsDesktopShortcuts(null, run).read()).rejects.toThrow(
      'PowerShell could not read the desktop shortcut',
    );
    await expect(
      new WindowsDesktopShortcuts(null, run).write(RUNNING, '1.8.0'),
    ).rejects.toThrow('PowerShell could not write the desktop shortcut');
  });

  it('asks Windows where the desktop is, since OneDrive may have moved it', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new WindowsDesktopShortcuts(null, run).read();

    expect(script(calls)).toContain(
      "[IO.Path]::Combine([Environment]::GetFolderPath('Desktop'), 'MyPreflight Transponder.lnk')",
    );
  });

  it('reads a Polish user name back intact', async () => {
    const target = 'C:\\Users\\Michał\\Downloads\\mypreflight-transponder.exe';
    const { run, calls } = recorder({
      stdout: base64(`${target}\nMyPreflight Transponder v1.8.0`),
      status: 'ok',
    });

    const shortcut = await new WindowsDesktopShortcuts(
      null,
      run,
      () => true,
    ).read();

    expect(shortcut?.target).toBe(target);
    expect(script(calls)).toContain(
      '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($link.Path + [char]10 + $link.Description))',
    );
  });

  it('points the shortcut at the executable, its folder and its icon', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new WindowsDesktopShortcuts(null, run).write(RUNNING, '1.8.0');

    expect(calls[0]?.file).toBe('powershell.exe');
    expect(script(calls)).toContain(`$link.Path = '${RUNNING}'`);
    expect(script(calls)).toContain(
      "$link.WorkingDirectory = 'C:\\Games\\Transponder'",
    );
    expect(script(calls)).toContain(`$link.SetIconLocation('${RUNNING}', 0)`);
    expect(script(calls)).toContain(
      "$link.Description = 'MyPreflight Transponder v1.8.0'",
    );
    expect(script(calls)).toContain('$link.Save()');
  });

  it('drafts the shortcut first, since only an existing one can be edited in Unicode', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new WindowsDesktopShortcuts(null, run).write(RUNNING, '1.8.0');

    expect(script(calls)).toContain(
      'if (-not [IO.File]::Exists($path)) { $draft = ',
    );
    expect(script(calls)).toContain(
      "[Activator]::CreateInstance([Type]::GetTypeFromProgID('Shell.Application'))",
    );
  });

  it('survives an apostrophe in the path', async () => {
    const { run, calls } = recorder({ stdout: '', status: 'ok' });

    await new WindowsDesktopShortcuts("D:\\Ola's desk", run).write(
      "D:\\Ola's stick\\mypreflight-transponder.exe",
      '1.8.0',
    );

    expect(script(calls)).toContain("'D:\\Ola''s desk'");
    expect(script(calls)).toContain(
      "$link.Path = 'D:\\Ola''s stick\\mypreflight-transponder.exe'",
    );
  });
});

const onWindows = process.platform === 'win32' ? describe : describe.skip;

onWindows('WindowsDesktopShortcuts against Windows', () => {
  const POWERSHELL_TIMEOUT_MS = 60_000;
  let desk: string;
  let apps: string;

  beforeEach(async () => {
    const root = realpathSync.native(
      await mkdtemp(join(tmpdir(), 'desktop-shortcut-')),
    );
    desk = join(root, "Ola's desk");
    apps = join(root, 'Michał');
    mkdirSync(desk);
    mkdirSync(apps);
  });

  afterEach(() => {
    rmSync(join(desk, '..'), { recursive: true, force: true });
  });

  function executable(name: string): string {
    const path = join(apps, name);
    writeFileSync(path, '');

    return path;
  }

  it(
    'finds no shortcut on an empty desktop',
    async () => {
      expect(await new WindowsDesktopShortcuts(desk).read()).toBeNull();
    },
    POWERSHELL_TIMEOUT_MS,
  );

  it(
    'writes a shortcut and reads the same target back',
    async () => {
      const shortcuts = new WindowsDesktopShortcuts(desk);
      const first = executable('mypreflight-transponder-1.8.0.exe');

      await shortcuts.write(first, '1.8.0');

      expect(await shortcuts.read()).toEqual({
        target: first,
        description: 'MyPreflight Transponder v1.8.0',
        targetExists: true,
      });
    },
    POWERSHELL_TIMEOUT_MS,
  );

  it(
    'reads a shortcut of the same name that the pilot made',
    async () => {
      const own = join(desk, 'my-own-build.exe');
      writeFileSync(own, '');
      const made = await runCommand('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; $link = [Activator]::CreateInstance([Type]::GetTypeFromProgID('WScript.Shell')).CreateShortcut([IO.Path]::Combine('${desk.replace(/'/g, "''")}', 'MyPreflight Transponder.lnk')); $link.TargetPath = '${own.replace(/'/g, "''")}'; $link.Save()`,
      ]);

      expect(made.status).toBe('ok');
      expect(await new WindowsDesktopShortcuts(desk).read()).toEqual({
        target: own,
        description: '',
        targetExists: true,
      });
    },
    POWERSHELL_TIMEOUT_MS,
  );

  it(
    'repoints the shortcut and notices when its target is gone',
    async () => {
      const shortcuts = new WindowsDesktopShortcuts(desk);
      const first = executable('mypreflight-transponder-1.8.0.exe');
      const second = executable('mypreflight-transponder-1.9.0.exe');

      await shortcuts.write(first, '1.8.0');
      await shortcuts.write(second, '1.9.0');
      rmSync(second);

      expect(await shortcuts.read()).toEqual({
        target: second,
        description: 'MyPreflight Transponder v1.9.0',
        targetExists: false,
      });
    },
    POWERSHELL_TIMEOUT_MS,
  );
});
