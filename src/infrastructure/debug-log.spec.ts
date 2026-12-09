import { join } from 'node:path';
import {
  DEBUG_LOG_BACKLOG,
  DebugLog,
  debugLogName,
  NO_FLIGHT,
} from './debug-log';

const DIRECTORY = join('C:', 'MyPreflight');

function recorder(callsign: string | null = 'LH433') {
  const files = new Map<string, string>();
  const paths: (string | null)[] = [];
  let today = new Date(2026, 11, 12, 18, 30);
  let flown = callsign;

  const log = new DebugLog({
    directory: DIRECTORY,
    callsign: () => flown,
    onPath: (path) => paths.push(path),
    now: () => today,
    append: (path, text) => files.set(path, `${files.get(path) ?? ''}${text}`),
  });

  return {
    log,
    files,
    paths,
    fly: (next: string | null) => {
      flown = next;
    },
    turnTo: (next: Date) => {
      today = next;
    },
  };
}

describe('debugLogName', () => {
  it('names the file after the day, month, year and callsign', () => {
    expect(debugLogName(new Date(2026, 11, 12), 'LH433')).toBe(
      'log-12-12-2026-LH433.txt',
    );
  });

  it('pads the day and month', () => {
    expect(debugLogName(new Date(2026, 0, 5), 'LOT1')).toBe(
      'log-05-01-2026-LOT1.txt',
    );
  });

  it('keeps only what a file name can carry from the callsign', () => {
    expect(debugLogName(new Date(2026, 11, 12), 'dlh/4 4:a')).toBe(
      'log-12-12-2026-DLH44A.txt',
    );
  });

  it('says there is no flight when there is no callsign', () => {
    expect(debugLogName(new Date(2026, 11, 12), null)).toBe(
      `log-12-12-2026-${NO_FLIGHT}.txt`,
    );
    expect(debugLogName(new Date(2026, 11, 12), ' / ')).toBe(
      `log-12-12-2026-${NO_FLIGHT}.txt`,
    );
  });
});

describe('DebugLog', () => {
  it('writes nothing while it is off', () => {
    const { log, files } = recorder();

    log.record('one');

    expect(log.isEnabled).toBe(false);
    expect(files.size).toBe(0);
  });

  it('starts the file with what this run logged before it was turned on', () => {
    const { log, files } = recorder();
    const path = join(DIRECTORY, 'log-12-12-2026-LH433.txt');

    log.record('before');
    expect(log.enable()).toBe(path);
    log.record('after');

    expect(files.get(path)).toBe('before\nafter\n');
  });

  it('holds only the most recent lines while it is off', () => {
    const { log, files } = recorder();

    for (let line = 0; line < DEBUG_LOG_BACKLOG + 5; line += 1) {
      log.record(`line-${line}`);
    }

    log.enable();

    const written = [...files.values()].join('').trimEnd().split('\n');
    expect(written).toHaveLength(DEBUG_LOG_BACKLOG);
    expect(written[0]).toBe('line-5');
  });

  it('stops writing once turned off, and says the file is closed', () => {
    const { log, files, paths } = recorder();
    const path = join(DIRECTORY, 'log-12-12-2026-LH433.txt');

    log.enable();
    log.record('kept');
    log.disable();
    log.record('dropped');

    expect(files.get(path)).toBe('kept\n');
    expect(paths).toEqual([path, null]);
  });

  it('moves to a new file when the flight changes', () => {
    const { log, files, paths, fly } = recorder(null);

    log.enable();
    log.record('waiting');
    fly('LH433');
    log.record('flying');

    expect(files.get(join(DIRECTORY, `log-12-12-2026-${NO_FLIGHT}.txt`))).toBe(
      'waiting\n',
    );
    expect(files.get(join(DIRECTORY, 'log-12-12-2026-LH433.txt'))).toBe(
      'flying\n',
    );
    expect(paths).toEqual([
      join(DIRECTORY, `log-12-12-2026-${NO_FLIGHT}.txt`),
      join(DIRECTORY, 'log-12-12-2026-LH433.txt'),
    ]);
  });

  it('moves to a new file at midnight', () => {
    const { log, files, turnTo } = recorder();

    log.enable();
    log.record('late');
    turnTo(new Date(2026, 11, 13, 0, 1));
    log.record('early');

    expect(files.get(join(DIRECTORY, 'log-12-12-2026-LH433.txt'))).toBe(
      'late\n',
    );
    expect(files.get(join(DIRECTORY, 'log-13-12-2026-LH433.txt'))).toBe(
      'early\n',
    );
  });

  it('cannot be turned on without a folder to write to', () => {
    const log = new DebugLog({ directory: null, callsign: () => 'LH433' });

    expect(log.enable()).toBeNull();
    expect(log.isEnabled).toBe(false);
  });

  it('keeps going when a line cannot be written', () => {
    const log = new DebugLog({
      directory: DIRECTORY,
      callsign: () => 'LH433',
      append: () => {
        throw new Error('disk full');
      },
    });

    log.enable();

    expect(() => log.record('lost')).not.toThrow();
  });
});
