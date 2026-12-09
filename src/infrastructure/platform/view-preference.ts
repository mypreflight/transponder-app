import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import type {
  DashboardView,
  ViewPreference,
} from '../../application/ports/dashboard-view';
import { type CommandRunner, runCommand } from './command-runner';

export const SIMPLE_VIEW_MARKER_FILE = 'simple-view.chosen';

export class FileViewPreference implements ViewPreference {
  constructor(
    private readonly path: string,
    private readonly run: CommandRunner = runCommand,
    private readonly exists: (path: string) => boolean = existsSync,
  ) {}

  read(): Promise<DashboardView> {
    return Promise.resolve(this.exists(this.path) ? 'simple' : 'rich');
  }

  async remember(view: DashboardView): Promise<void> {
    if (view === 'rich') {
      await rm(this.path, { force: true });

      return;
    }

    if (this.exists(this.path)) {
      return;
    }

    await writeFile(this.path, '');
    await this.run('attrib.exe', ['+h', this.path]);
  }
}

export class InMemoryViewPreference implements ViewPreference {
  private view: DashboardView = 'rich';

  read(): Promise<DashboardView> {
    return Promise.resolve(this.view);
  }

  remember(view: DashboardView): Promise<void> {
    this.view = view;

    return Promise.resolve();
  }
}
