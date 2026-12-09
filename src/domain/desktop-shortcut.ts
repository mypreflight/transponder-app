import { isUpdateAvailable } from './release';

export const SHORTCUT_NAME = 'MyPreflight Transponder';

const OUR_DESCRIPTION = /^MyPreflight Transponder v(\S+)$/;

export type DesktopShortcut = {
  target: string;
  description: string;
  targetExists: boolean;
};

export type ShortcutChange = 'create' | 'repoint' | 'none';

export function shortcutDescription(version: string): string {
  return `${SHORTCUT_NAME} v${version}`;
}

export function shortcutChange(
  shortcut: DesktopShortcut | null,
  placedBefore: boolean,
  executable: string,
  version: string,
): ShortcutChange {
  if (shortcut === null) {
    return placedBefore ? 'none' : 'create';
  }

  const opens = OUR_DESCRIPTION.exec(shortcut.description)?.[1];

  if (opens === undefined) {
    return 'none';
  }

  if (shortcut.target.toLowerCase() === executable.toLowerCase()) {
    return opens === version ? 'none' : 'repoint';
  }

  if (shortcut.targetExists && isUpdateAvailable(version, opens)) {
    return 'none';
  }

  return 'repoint';
}
