import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import type { ShortcutMarker } from '../../application/ports/desktop-shortcut';
import { type CommandRunner, runCommand } from './command-runner';

export const SHORTCUT_MARKER_FILE = 'desktop-shortcut.placed';

export class FileShortcutMarker implements ShortcutMarker {
  constructor(
    private readonly path: string,
    private readonly run: CommandRunner = runCommand,
    private readonly exists: (path: string) => boolean = existsSync,
  ) {}

  placed(): Promise<boolean> {
    return Promise.resolve(this.exists(this.path));
  }

  async remember(): Promise<void> {
    if (this.exists(this.path)) {
      return;
    }

    await writeFile(this.path, '');
    await this.run('attrib.exe', ['+h', this.path]);
  }
}

export class InMemoryShortcutMarker implements ShortcutMarker {
  private wasPlaced = false;

  placed(): Promise<boolean> {
    return Promise.resolve(this.wasPlaced);
  }

  remember(): Promise<void> {
    this.wasPlaced = true;

    return Promise.resolve();
  }
}
