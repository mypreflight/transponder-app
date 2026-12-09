import {
  type DesktopShortcut,
  shortcutChange,
  shortcutDescription,
} from './desktop-shortcut';

const RUNNING = 'C:\\Games\\Transponder\\mypreflight-transponder-1.8.0.exe';

function ours(
  target: string,
  version: string,
  targetExists = true,
): DesktopShortcut {
  return { target, description: shortcutDescription(version), targetExists };
}

describe('shortcutChange', () => {
  it('puts a shortcut on the desktop the first time', () => {
    expect(shortcutChange(null, false, RUNNING, '1.8.0')).toBe('create');
  });

  it('leaves the desktop alone once the pilot deleted the shortcut', () => {
    expect(shortcutChange(null, true, RUNNING, '1.8.0')).toBe('none');
  });

  it('leaves a shortcut that already opens this version', () => {
    expect(shortcutChange(ours(RUNNING, '1.8.0'), true, RUNNING, '1.8.0')).toBe(
      'none',
    );
  });

  it('matches the path the way Windows does, ignoring case', () => {
    expect(
      shortcutChange(
        ours(RUNNING.toUpperCase(), '1.8.0'),
        true,
        RUNNING,
        '1.8.0',
      ),
    ).toBe('none');
  });

  it('refreshes the version when a newer build replaced the same file', () => {
    expect(shortcutChange(ours(RUNNING, '1.7.0'), true, RUNNING, '1.8.0')).toBe(
      'repoint',
    );
  });

  it('follows a newer version started from another file', () => {
    const older = 'C:\\Games\\Transponder\\mypreflight-transponder.exe';

    expect(shortcutChange(ours(older, '1.7.0'), true, RUNNING, '1.8.0')).toBe(
      'repoint',
    );
  });

  it('follows the same version started from another file', () => {
    const copy = 'D:\\Stick\\mypreflight-transponder-1.8.0.exe';

    expect(shortcutChange(ours(copy, '1.8.0'), true, RUNNING, '1.8.0')).toBe(
      'repoint',
    );
  });

  it('keeps a shortcut that opens a newer version when an old one is started', () => {
    const newer =
      'C:\\Users\\Ola\\Downloads\\mypreflight-transponder-1.9.0.exe';

    expect(shortcutChange(ours(newer, '1.9.0'), true, RUNNING, '1.8.0')).toBe(
      'none',
    );
  });

  it('repoints a shortcut to a newer version whose file is gone', () => {
    const gone = 'C:\\Users\\Ola\\Downloads\\mypreflight-transponder-1.9.0.exe';

    expect(
      shortcutChange(ours(gone, '1.9.0', false), true, RUNNING, '1.8.0'),
    ).toBe('repoint');
  });

  it('never touches a shortcut of the same name the app did not make', () => {
    const mine: DesktopShortcut = {
      target: 'C:\\Tools\\my-own-build.exe',
      description: 'my own build',
      targetExists: true,
    };

    expect(shortcutChange(mine, false, RUNNING, '1.8.0')).toBe('none');
  });
});
