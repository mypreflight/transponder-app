import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DebugLog } from './debug-log';
import { Logger, redact } from './logger';

describe('redact', () => {
  it('hides a device code, which is a credential until the sign-in ends', () => {
    expect(redact('{"deviceCode":"8aPgRni6cPqzGUjmZPq29KO9"}')).toBe(
      '{"deviceCode":"[redacted]"}',
    );
  });

  it('hides a bearer token', () => {
    expect(redact('Authorization: Bearer eyJhbGciOi.J9.abc-_123')).toBe(
      'Authorization: Bearer [redacted]',
    );
  });

  it('hides tokens and passwords in serialized payloads', () => {
    expect(
      redact('{"refreshToken":"abc123","password":"P@$$w0rd","other":"kept"}'),
    ).toBe(
      '{"refreshToken":"[redacted]","password":"[redacted]","other":"kept"}',
    );
  });

  it('leaves ordinary messages alone', () => {
    expect(redact('published 42 reports for AAL4908')).toBe(
      'published 42 reports for AAL4908',
    );
  });
});

describe('Logger', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ft-logger-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('writes to the file it was given', () => {
    const path = join(directory, 'app.log');

    new Logger('info', path).info('wheels up');

    expect(existsSync(path)).toBe(true);
  });

  it('keeps talking to the screen when there is nowhere to write', () => {
    const lines: string[] = [];

    new Logger('info', null, 'app', (line) => lines.push(line)).info(
      'wheels up',
    );

    expect(lines[0]).toContain('wheels up');
    expect(directory).toBeTruthy();
  });

  describe('in debug mode', () => {
    function debugging(directory: string) {
      const screen: string[] = [];
      const appLog = join(directory, 'app.log');
      const debugLog = new DebugLog({ directory, callsign: () => 'LH433' });
      const logger = new Logger(
        'info',
        appLog,
        'app',
        (line) => screen.push(line),
        debugLog,
      );

      return { screen, appLog, debugLog, logger };
    }

    it('puts every level, from every scope, into the debug file', () => {
      const { debugLog, logger } = debugging(directory);

      const path = debugLog.enable() ?? '';
      logger.child('gsx').debug('hello from GSX');
      logger.info('wheels up');

      const written = readFileSync(path, 'utf-8');
      expect(written).toContain('DEBUG [gsx] hello from GSX');
      expect(written).toContain('INFO  [app] wheels up');
    });

    it('includes the debug lines logged before it was turned on', () => {
      const { debugLog, logger } = debugging(directory);

      logger.child('gsx').debug('connecting to GSX');
      const path = debugLog.enable() ?? '';

      expect(readFileSync(path, 'utf-8')).toContain('connecting to GSX');
    });

    it('shows debug lines on screen only while it is on', () => {
      const { screen, debugLog, logger } = debugging(directory);

      logger.debug('hidden');
      debugLog.enable();
      logger.debug('shown');

      expect(screen.join('\n')).not.toContain('hidden');
      expect(screen.join('\n')).toContain('shown');
    });

    it('keeps debug lines out of the everyday log file', () => {
      const { appLog, debugLog, logger } = debugging(directory);

      debugLog.enable();
      logger.debug('chatter');
      logger.info('wheels up');

      const everyday = readFileSync(appLog, 'utf-8');
      expect(everyday).toContain('wheels up');
      expect(everyday).not.toContain('chatter');
    });

    it('redacts what it writes', () => {
      const { debugLog, logger } = debugging(directory);

      const path = debugLog.enable() ?? '';
      logger.debug('Authorization: Bearer abc.def.ghi');

      expect(readFileSync(path, 'utf-8')).toContain('Bearer [redacted]');
      expect(readFileSync(path, 'utf-8')).not.toContain('abc.def.ghi');
    });
  });
});
