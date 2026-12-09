import type { DesktopShortcut } from '../../domain/desktop-shortcut';

export interface DesktopShortcuts {
  read(): Promise<DesktopShortcut | null>;
  write(executable: string, version: string): Promise<void>;
}

export interface ShortcutMarker {
  placed(): Promise<boolean>;
  remember(): Promise<void>;
}
