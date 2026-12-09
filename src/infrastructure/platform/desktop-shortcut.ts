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

const UTF8_OUTPUT =
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)';

export class WindowsDesktopShortcuts implements DesktopShortcuts {
  constructor(
    private readonly folder: string | null = null,
    private readonly run: CommandRunner = runCommand,
    private readonly exists: (path: string) => boolean = existsSync,
  ) {}

  async read(): Promise<DesktopShortcut | null> {
    const result = await this.powershell(
      'read the desktop shortcut',
      `${UTF8_OUTPUT}; ${this.locate()}; if ([IO.File]::Exists($path)) { $link = ${WSCRIPT_SHELL}.CreateShortcut($path); $link.TargetPath; $link.Description }`,
    );

    if (result.stdout === '') {
      return null;
    }

    const [target = '', description = ''] = result.stdout.split(/\r?\n/);

    return {
      target,
      description,
      targetExists: target !== '' && this.exists(target),
    };
  }

  async write(executable: string, version: string): Promise<void> {
    await this.powershell(
      'write the desktop shortcut',
      `${this.locate()}; $link = ${WSCRIPT_SHELL}.CreateShortcut($path); $link.TargetPath = ${quoted(executable)}; $link.WorkingDirectory = ${quoted(win32.dirname(executable))}; $link.IconLocation = ${quoted(`${executable},0`)}; $link.Description = ${quoted(shortcutDescription(version))}; $link.Save()`,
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
