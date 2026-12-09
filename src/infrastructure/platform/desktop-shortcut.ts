import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import type { DesktopShortcuts } from '../../application/ports/desktop-shortcut';
import {
  type DesktopShortcut,
  SHORTCUT_NAME,
  shortcutDescription,
} from '../../domain/desktop-shortcut';
import {
  type CommandResult,
  type CommandRunner,
  runCommand,
} from './command-runner';

const WSCRIPT_SHELL =
  "[Activator]::CreateInstance([Type]::GetTypeFromProgID('WScript.Shell'))";

const SHELL_APPLICATION =
  "[Activator]::CreateInstance([Type]::GetTypeFromProgID('Shell.Application'))";

const OPEN_LINK = `$link = ${SHELL_APPLICATION}.NameSpace([IO.Path]::GetDirectoryName($path)).ParseName([IO.Path]::GetFileName($path)).GetLink`;

export class WindowsDesktopShortcuts implements DesktopShortcuts {
  constructor(
    private readonly folder: string | null = null,
    private readonly run: CommandRunner = runCommand,
    private readonly exists: (path: string) => boolean = existsSync,
  ) {}

  async read(): Promise<DesktopShortcut | null> {
    const result = await this.powershell(
      'read the desktop shortcut',
      `${this.locate()}; if ([IO.File]::Exists($path)) { ${OPEN_LINK}; ${base64('$link.Path')}; ${base64('$link.Description')} }`,
    );

    if (result.stdout === '') {
      return null;
    }

    const [target = '', description = ''] = result.stdout
      .split(/\r?\n/)
      .map((line) => Buffer.from(line, 'base64').toString('utf-8'));

    return {
      target,
      description,
      targetExists: target !== '' && this.exists(target),
    };
  }

  async write(executable: string, version: string): Promise<void> {
    await this.powershell(
      'write the desktop shortcut',
      `${this.locate()}; if (-not [IO.File]::Exists($path)) { $draft = ${WSCRIPT_SHELL}.CreateShortcut($path); $draft.TargetPath = [Environment]::SystemDirectory; $draft.Save() }; ${OPEN_LINK}; $link.Path = ${quoted(executable)}; $link.WorkingDirectory = ${quoted(win32.dirname(executable))}; $link.SetIconLocation(${quoted(executable)}, 0); $link.Description = ${quoted(shortcutDescription(version))}; $link.Save()`,
    );
  }

  private locate(): string {
    const folder =
      this.folder === null
        ? "[Environment]::GetFolderPath('Desktop')"
        : quoted(this.folder);

    return `$path = [IO.Path]::Combine(${folder}, ${quoted(`${SHORTCUT_NAME}.lnk`)})`;
  }

  private async powershell(
    purpose: string,
    script: string,
  ): Promise<CommandResult> {
    const result = await this.run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; ${script}`,
    ]);

    if (result.status !== 'ok') {
      throw new Error(`PowerShell could not ${purpose}`);
    }

    return result;
  }
}

function quoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function base64(expression: string): string {
  return `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(${expression}))`;
}
