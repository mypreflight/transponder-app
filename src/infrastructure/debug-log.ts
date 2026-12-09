import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEBUG_LOG_BACKLOG = 2_000;

export const NO_FLIGHT = 'no-flight';

export type DebugLogOptions = {
  directory: string | null;
  callsign: () => string | null;
  onPath?: (path: string | null) => void;
  now?: () => Date;
  append?: (path: string, text: string) => void;
};

export function debugLogName(date: Date, callsign: string | null): string {
  const day = twoDigits(date.getDate());
  const month = twoDigits(date.getMonth() + 1);
  const safe = (callsign ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '');

  return `log-${day}-${month}-${date.getFullYear()}-${safe === '' ? NO_FLIGHT : safe}.txt`;
}

export class DebugLog {
  private enabled = false;
  private backlog: string[] = [];
  private current: string | null = null;
  private readonly directory: string | null;
  private readonly callsign: () => string | null;
  private readonly onPath: (path: string | null) => void;
  private readonly now: () => Date;
  private readonly append: (path: string, text: string) => void;

  constructor(options: DebugLogOptions) {
    this.directory = options.directory;
    this.callsign = options.callsign;
    this.onPath = options.onPath ?? (() => undefined);
    this.now = options.now ?? (() => new Date());
    this.append =
      options.append ??
      ((path, text) => appendFileSync(path, text, { encoding: 'utf-8' }));
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  path(): string | null {
    return this.directory === null
      ? null
      : join(this.directory, debugLogName(this.now(), this.callsign()));
  }

  enable(): string | null {
    const path = this.path();

    if (path === null) {
      return null;
    }

    this.enabled = true;
    this.current = path;
    this.onPath(path);

    const backlog = this.backlog;
    this.backlog = [];

    if (backlog.length > 0) {
      this.write(backlog);
    }

    return path;
  }

  disable(): void {
    this.enabled = false;
    this.current = null;
    this.onPath(null);
  }

  record(line: string): void {
    if (this.enabled) {
      this.write([line]);

      return;
    }

    this.backlog.push(line);

    if (this.backlog.length > DEBUG_LOG_BACKLOG) {
      this.backlog.shift();
    }
  }

  private write(lines: string[]): void {
    const path = this.path();

    if (path === null) {
      return;
    }

    if (path !== this.current) {
      this.current = path;
      this.onPath(path);
    }

    try {
      this.append(path, `${lines.join('\n')}\n`);
    } catch {
      return;
    }
  }
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}
