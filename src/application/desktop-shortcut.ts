import {
  type ShortcutChange,
  shortcutChange,
} from '../domain/desktop-shortcut';
import type {
  DesktopShortcuts,
  ShortcutMarker,
} from './ports/desktop-shortcut';
import { describeError } from './supervisor';

export type ShortcutLogger = {
  info(message: string): void;
  warn(message: string): void;
};

export class DesktopShortcutKeeper {
  constructor(
    private readonly shortcuts: DesktopShortcuts,
    private readonly marker: ShortcutMarker,
    private readonly logger: ShortcutLogger,
  ) {}

  async keep(executable: string, version: string): Promise<ShortcutChange> {
    try {
      const change = shortcutChange(
        await this.shortcuts.read(),
        await this.marker.placed(),
        executable,
        version,
      );

      if (change === 'none') {
        return change;
      }

      await this.shortcuts.write(executable, version);
      await this.marker.remember();
      this.logger.info(
        change === 'create'
          ? `put a MyPreflight Transponder shortcut on the desktop that opens v${version}`
          : `the desktop shortcut now opens v${version}`,
      );

      return change;
    } catch (error) {
      this.logger.warn(
        `could not update the desktop shortcut: ${describeError(error)}`,
      );

      return 'none';
    }
  }
}
