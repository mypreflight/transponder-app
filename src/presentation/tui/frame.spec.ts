import type { DashboardView } from '../../application/ports/dashboard-view';
import { StatusRegistry } from '../../application/status';
import {
  type FramePrompt,
  MIN_COLUMNS,
  renderFrame,
  renderTitle,
} from './frame';
import { visibleWidth } from './style';

type Options = {
  logs?: string[];
  showLogs?: boolean;
  rows?: number | null;
  view?: DashboardView;
  prompt?: FramePrompt | null;
};

function frame(
  columns: number,
  mutate: (status: StatusRegistry) => void = () => undefined,
  options: Options = {},
): string[] {
  const status = new StatusRegistry();
  mutate(status);

  return renderFrame({
    status: status.snapshot(),
    version: '0.3.0',
    columns,
    rows: options.rows ?? null,
    view: options.view ?? 'rich',
    logs: options.logs ?? [],
    showLogs: options.showLogs ?? false,
    prompt: options.prompt ?? null,
  });
}

function plainLines(
  columns: number,
  mutate?: (status: StatusRegistry) => void,
  options?: Options,
): string[] {
  process.env.NO_COLOR = '1';

  try {
    return frame(columns, mutate, options);
  } finally {
    delete process.env.NO_COLOR;
  }
}

function plain(
  columns: number,
  mutate?: (status: StatusRegistry) => void,
  options?: Options,
): string {
  return plainLines(columns, mutate, options).join('\n');
}

function signedIn(status: StatusRegistry): void {
  status.set('api', 'connected');
  status.setCrew({ name: 'Oskar Barcz', email: 'pilot@example.com' });
}

function signingIn(status: StatusRegistry): void {
  status.set('api', 'unauthorised');
  status.setFault('api', 'not signed in; press s to sign in');
  status.setSignIn({
    userCode: 'BCDF-GHJK',
    verificationUri: 'https://mypreflight.io/activate',
  });
}

function onService(status: StatusRegistry): void {
  signedIn(status);
  status.setService({
    callsign: 'DLH5540',
    departure: { iata: 'BER', icao: 'EDDB', name: 'Berlin' },
    arrival: { iata: 'WAW', icao: 'EPWA', name: 'Warsaw Chopin' },
    airframe: 'B77W',
    registration: 'SP-LVD',
  });
}

function transmitting(status: StatusRegistry): void {
  status.setCallsign('LH455');
  status.setAircraftIdentifier('SP-LVD');
  status.setTransponder('2000', 451.4);
  status.setTransmitting(true);
  status.recordAcceptedReport(new Date(Date.UTC(2026, 7, 14, 11, 30, 30)));
}

function boarding(status: StatusRegistry): void {
  status.setGroundHandling(
    'connected',
    [
      {
        id: 'boarding',
        state: 'performing',
        phase: 'front loader loading',
        operator: null,
        passengers: { done: 30, total: 122 },
        bagsPercent: 40,
        cargo: [
          {
            hold: 'front',
            unit: 'ULDs',
            done: 16,
            total: 20,
            trip: 5,
            trips: 5,
          },
        ],
        fuel: null,
      },
      {
        id: 'jetway',
        state: 'completed',
        phase: 'docked',
        operator: null,
        passengers: null,
        bagsPercent: null,
        cargo: [],
        fuel: null,
      },
    ],
    { airport: 'EDDB', parking: 'Terminal 1 - A Gates|Gate A15' },
  );
}

function busy(status: StatusRegistry): void {
  onService(status);
  transmitting(status);
  boarding(status);
  status.setPresence('Boarding', 'EPWA -> EDDF');
  status.setLatestRelease('0.8.0');
  status.setFault('adsb', 'x'.repeat(400));
  status.setDebugLog('C:\\Users\\pilot\\Downloads\\log-09-12-2026-LH455.txt');
}

const LOG_LINES = Array.from(
  { length: 40 },
  (_, index) =>
    `2026-12-09T22:08:${String(index % 60).padStart(2, '0')}.146Z DEBUG [gsx] line-${index}`,
);

describe('renderFrame', () => {
  describe.each(['rich', 'simple'] as DashboardView[])(
    'the %s view',
    (view) => {
      it.each([24, 40, 56, 80, 88, 120])(
        'never draws past %i columns, in colour or without',
        (columns) => {
          for (const rows of [null, 24, 30, 50]) {
            for (const lines of [
              frame(columns, busy, {
                rows,
                view,
                logs: LOG_LINES,
                showLogs: true,
              }),
              plainLines(columns, busy, {
                rows,
                view,
                logs: LOG_LINES,
                showLogs: true,
              }),
            ]) {
              for (const line of lines) {
                expect(visibleWidth(line)).toBeLessThanOrEqual(columns);
              }
            }
          }
        },
      );

      it.each([10, 24, 30, 50])(
        'never draws more than %i rows, and keeps the keys on the last one',
        (rows) => {
          for (const columns of [40, 88]) {
            const lines = plainLines(columns, busy, {
              rows,
              view,
              logs: LOG_LINES,
              showLogs: true,
            });

            expect(lines).toHaveLength(rows);
            expect(lines.at(-1)).toContain('[v] view');
          }
        },
      );

      it('stays clear of the bottom-right cell, so the terminal never scrolls', () => {
        const last = frame(80, signedIn, { rows: 30, view }).at(-1) ?? '';

        expect(visibleWidth(last)).toBeLessThan(80);
      });

      it('survives an absurdly narrow terminal', () => {
        expect(() => frame(1, busy, { view })).not.toThrow();

        for (const line of frame(1, busy, { view })) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(MIN_COLUMNS);
        }
      });

      it('offers to switch the view', () => {
        expect(plain(88, signedIn, { view })).toContain('[v] view');
      });
    },
  );

  it('pins the keys to the bottom of a tall terminal', () => {
    const lines = plainLines(88, signedIn, { rows: 40 });

    expect(lines).toHaveLength(40);
    expect(lines.at(-1)).toContain('[s] sign out');
    expect(lines.at(-2)).toBe('');
  });

  it('draws only what it has without a terminal height to fill', () => {
    const lines = plainLines(88, signedIn);

    expect(lines.at(-1)).toContain('[s] sign out');
    expect(lines.at(-3)).toContain('╰');
  });

  describe('the header', () => {
    it('shows the wordmark, the pilot and the version', () => {
      const header = plainLines(88, signedIn)[1] ?? '';

      expect(header).toMatch(
        /^ {2}MYPREFLIGHT · transponder +Oskar Barcz · v0\.3\.0 {2}$/,
      );
    });

    it('says when nobody is signed in', () => {
      expect(plainLines(88)[1]).toContain('not signed in · v0.3.0');
    });

    it('names a newer release beside the version', () => {
      expect(
        plainLines(88, (status) => status.setLatestRelease('0.8.0'))[1],
      ).toContain('v0.3.0 · v0.8.0 is out');
    });

    it('follows the download, then says it is saved', () => {
      expect(
        plainLines(88, (status) => {
          status.setLatestRelease('0.8.0');
          status.setUpdate({
            phase: 'downloading',
            receivedBytes: 12 * 1_048_576,
            totalBytes: 48 * 1_048_576,
          });
        })[1],
      ).toContain('v0.3.0 · downloading 25%');

      expect(
        plainLines(88, (status) => {
          status.setLatestRelease('0.8.0');
          status.setUpdate({ phase: 'saved', path: 'C:\\Downloads\\x.exe' });
        })[1],
      ).toContain('v0.3.0 · update saved');
    });

    it('drops the pilot before it lets the version go', () => {
      const header = plainLines(40, signedIn)[1] ?? '';

      expect(header).not.toContain('Oskar');
      expect(header).toContain('v0.3.0');
    });
  });

  describe('the status line', () => {
    it('puts every link on one line with the versions it knows', () => {
      const line =
        plainLines(88, (status) => {
          status.set('simulator', 'connected');
          status.set('api', 'connected');
          status.set('adsb', 'connected');
          status.set('discord', 'connected');
          status.setServiceVersion('api', '3.108.0');
          status.setServiceVersion('adsb', '1.2.9');
        })[2] ?? '';

      expect(line).toMatch(
        /^ {2}● sim {3}● tracker 3\.108\.0 {3}● adsb 1\.2\.9 {3}● discord +presence off {2}$/,
      );
    });

    it('names a link that is not connected, beside a shape that says so without colour', () => {
      const lines = plain(88, (status) => {
        status.set('simulator', 'waiting-for-flight');
        status.set('api', 'unauthorised');
        status.set('adsb', 'disconnected');
        status.set('discord', 'standby');
      });

      expect(lines).toContain('~ sim waiting');
      expect(lines).toContain('! tracker unauthorised');
      expect(lines).toContain('○ adsb offline');
      expect(lines).toContain('◌ discord standby');
    });

    it('says when Discord rich presence is on', () => {
      expect(
        plain(88, (status) => status.setPresence('Boarding', 'EPWA -> EDDF')),
      ).toContain('presence on');
    });

    it('flows onto a second line rather than cutting a link off', () => {
      const lines = plain(40, (status) => {
        status.setServiceVersion('api', '3.108.0');
      });

      expect(lines).toContain('tracker offline 3.108.0');
      expect(lines).toContain('presence off');
    });
  });

  describe('the transponder box', () => {
    it('reads like the face of a transponder: values over their labels', () => {
      const lines = plainLines(88, transmitting);
      const values = lines.findIndex((line) => line.includes('LH455'));

      expect(lines[values]).toMatch(
        /LH455 {7}2000 {6} MODE C {5}SP-LVD {4}451 kt {4}11:30:30z/,
      );
      expect(lines[values + 1]).toMatch(
        /callsign {4}squawk {4}mode {8}tail {6}GS {8}last report/,
      );
    });

    it('marks MODE C and STBY as badges', () => {
      expect(frame(88, transmitting).join('\n')).toContain(
        '\u001b[7m\u001b[32m MODE C ',
      );
      expect(frame(88).join('\n')).toContain('\u001b[7m\u001b[90m STBY ');
    });

    it('reads mode from the switch, not the network', () => {
      expect(plain(88, (status) => status.setTransmitting(false))).toContain(
        ' STBY ',
      );
    });

    it('shows a dash for anything the simulator has not said yet', () => {
      const lines = plainLines(88);
      const values = lines.findIndex((line) => line.includes(' STBY '));

      expect(lines[values]).toMatch(/│ — {11}— {9} STBY {5}— {7}— {5}— +│/);
    });

    it('turns into one reading per row when the readout does not fit', () => {
      const lines = plain(40, transmitting);

      expect(lines).toContain('callsign     LH455');
      expect(lines).toContain('squawk       2000');
      expect(lines).toContain('mode          MODE C');
      expect(lines).toContain('GS           451 kt');
      expect(lines).toContain('last report  11:30:30z');
    });

    it('brackets nothing but keys', () => {
      const lines = plainLines(88, busy)
        .filter((line) => !line.includes('[v] view') && !line.includes('[s] '))
        .join('\n');

      expect(lines).not.toMatch(/\[(?!d\]|u\])/);
    });
  });

  describe('the flight box', () => {
    it('reads the current flight as callsign, route, airframe and tail', () => {
      const lines = plain(120, onService);

      expect(lines).toContain('DLH5540   BER Berlin → WAW Warsaw Chopin');
      expect(lines).toContain('airframe B77W   tail SP-LVD');
    });

    it('drops the airport names before it lets the route be cut off', () => {
      const lines = plain(40, onService);

      expect(lines).toContain('DLH5540   BER → WAW');
      expect(lines).not.toContain('Warsa');
    });

    it('says there is no current flight when there is none', () => {
      expect(plain(88, signedIn)).toContain('no current flight');
    });

    it('shows what Discord shows while rich presence is on', () => {
      expect(
        plain(88, (status) => {
          onService(status);
          status.setPresence('Boarding', 'EPWA -> EDDF');
        }),
      ).toContain('discord  EPWA -> EDDF · Boarding');
    });
  });

  describe('the ground box', () => {
    it('is not drawn at all when GSX has reported nothing', () => {
      expect(plain(88)).not.toContain('GROUND');
    });

    it('is not drawn when GSX is connected but every service is merely offered', () => {
      expect(
        plain(88, (status) =>
          status.setGroundHandling('connected', [], {
            airport: 'EDDB',
            parking: 'Gate A15',
          }),
        ),
      ).not.toContain('GROUND');
    });

    it('names each service, its state, a bar for its slowest counter and its progress', () => {
      expect(plain(88, boarding)).toMatch(
        /boarding {4}RUNNING {2}██░░░░░░ {2}30\/122 pax · bags 40% · front 16\/20 ULDs/,
      );
    });

    it('draws a service with no progress as its state and phase, with no bar', () => {
      expect(plain(88, boarding)).toMatch(/jetway {6}DONE {15}docked/);
    });

    it('draws no bar for refuelling, because GSX moves its own target as it goes', () => {
      const row =
        plainLines(88, (status) =>
          status.setGroundHandling(
            'connected',
            [
              {
                id: 'refueling',
                state: 'performing',
                phase: null,
                operator: null,
                passengers: null,
                bagsPercent: null,
                cargo: [],
                fuel: { loaded: 2500, aircraftTotal: 5000, unit: 'kg' },
              },
            ],
            { airport: null, parking: null },
          ),
        ).find((line) => line.includes('refueling')) ?? '';

      expect(row).toMatch(/refueling {3}RUNNING {12}2500 kg loaded/);
      expect(row).not.toContain('█');
    });

    it('drops the bars when the box is narrow', () => {
      const drawn = plain(40, boarding);

      expect(drawn).not.toContain('█');
      expect(drawn).toContain('boarding    RUNNING  30/122');
    });

    it('puts the stand in the heading, without the terminal it is buried in', () => {
      const drawn = plain(88, boarding);

      expect(drawn).toMatch(/╭─ GROUND ─+ EDDB · Gate A15 ─╮/);
      expect(drawn).not.toContain('Terminal 1 - A Gates');
    });

    it('leaves the stand out when GSX has not named one', () => {
      const drawn = plain(88, (status) => {
        boarding(status);
        status.setGroundHandling(
          'connected',
          status.snapshot().groundServices,
          {
            airport: null,
            parking: null,
          },
        );
      });

      expect(drawn).toMatch(/╭─ GROUND ─+╮/);
    });

    it('tells the states apart without any colour at all', () => {
      const drawn = plain(88, boarding);

      expect(drawn).toContain('RUNNING');
      expect(drawn).toContain('DONE');
    });

    it('cuts a long detail off with an ellipsis rather than spilling out of the box', () => {
      const drawn = plainLines(40, (status) =>
        status.setGroundHandling(
          'connected',
          [
            {
              id: 'boarding',
              state: 'performing',
              phase: 'x'.repeat(300),
              operator: null,
              passengers: null,
              bagsPercent: null,
              cargo: [],
              fuel: null,
            },
          ],
          { airport: null, parking: null },
        ),
      );
      const row = drawn.find((line) => line.includes('boarding')) ?? '';

      expect(row).toMatch(/x… │$/);
      expect(visibleWidth(row)).toBe(40);
    });
  });

  describe('notices', () => {
    it('puts the code and the address in front of the pilot while signing in', () => {
      expect(plain(88, signingIn)).toContain(
        'sign in — approve code BCDF-GHJK at https://mypreflight.io/activate',
      );
    });

    it('offers to cancel a sign-in rather than start another', () => {
      const lines = plain(88, signingIn);

      expect(lines).not.toContain('[s] sign in');
      expect(lines).toContain('[esc] cancel');
    });

    it('keeps a long sign-in address whole by wrapping it', () => {
      const lines = plain(60, (status) => {
        signingIn(status);
        status.setSignIn({
          userCode: 'BCDF-GHJK',
          verificationUri: 'https://staging.mypreflight.io/activate',
        });
      });

      expect(lines).toContain('https://staging.mypreflight.io/activate');
    });

    it('asks the pilot to download a newer release, and says where it lands', () => {
      expect(plain(88, (status) => status.setLatestRelease('0.8.0'))).toContain(
        'update — v0.8.0 is out — press [u] to save it to your Downloads folder',
      );
    });

    it('says nothing about updates when this is the newest build', () => {
      const lines = plain(88, (status) => status.setLatestRelease('0.3.0'));

      expect(lines).not.toContain('press [u]');
      expect(lines).not.toContain('is out');
    });

    it('follows the download while it runs, and stops offering it', () => {
      const lines = plain(88, (status) => {
        status.setLatestRelease('0.8.0');
        status.setUpdate({
          phase: 'downloading',
          receivedBytes: 12 * 1_048_576,
          totalBytes: 48 * 1_048_576,
        });
      });

      expect(lines).toContain('downloading v0.8.0 — 25% of 48.0MB');
      expect(lines).not.toContain('press [u]');
    });

    it('says where the download went, and what to do with it', () => {
      const lines = plain(80, (status) => {
        status.setLatestRelease('0.8.0');
        status.setUpdate({
          phase: 'saved',
          path: 'C:\\Users\\pilot\\Downloads\\mypreflight-transponder-0.8.0.exe',
        });
      });

      expect(lines).toContain('mypreflight-transponder-0.8.0.exe');
      expect(lines).toContain('swap the executable for it');
    });

    it('offers another go when the download failed', () => {
      expect(
        plain(88, (status) => {
          status.setLatestRelease('0.8.0');
          status.setUpdate({
            phase: 'failed',
            reason: 'the connection dropped',
          });
        }),
      ).toContain('the connection dropped — press [u] to try again');
    });

    it('says so when the folder it runs from takes no writes', () => {
      expect(
        plain(88, (status) =>
          status.setStorageFault(
            'cannot write to C:\\Program Files\\MyPreflight',
          ),
        ),
      ).toContain('storage — cannot write to');
    });

    it('says why a connection is unhappy, not only that it is', () => {
      expect(
        plain(88, (status) =>
          status.setFault('simulator', 'the simulator is not running'),
        ),
      ).toContain('! simulator — the simulator is not running');
    });

    it('leads with the fault the pilot can act on', () => {
      const lines = plain(88, (status) => {
        status.setFault('adsb', 'adsb is unhappy');
        status.setFault('simulator', 'the simulator is not running');
      });

      expect(lines).toContain('! simulator');
      expect(lines).not.toContain('adsb is unhappy');
    });

    it('wraps a long fault to the gutter rather than cutting it off', () => {
      const rows = plainLines(80, (status) => {
        status.setFault(
          'simulator',
          'connect ECONNREFUSED 192.168.1.20:500 check MSFS is running there, ' +
            'its SimConnect.xml has an IPv4 block, and the port is open',
        );
      });
      const first = rows.findIndex((row) => row.includes('! simulator'));

      expect(rows[first]).toContain('connect ECONNREFUSED');
      expect(rows.slice(first, first + 3).join('\n')).toContain('the port is');
      expect(rows[first + 1]).toMatch(/^ {16}\S/);
    });

    it('bounds a fault so a long body cannot eat the frame', () => {
      const rows = plainLines(80, (status) => {
        status.setFault('adsb', 'x'.repeat(2000));
      });
      const first = rows.findIndex((row) => row.includes('! adsb'));
      const used = rows.slice(first).findIndex((row) => row.trim() === '');

      expect(used).toBeLessThanOrEqual(3);
      expect(rows.slice(first, first + 3).join('')).toContain('…');
    });

    it('shows nothing at all when nothing is wrong', () => {
      expect(plain(88, signedIn)).not.toContain('!');
    });
  });

  describe('the log pane', () => {
    it('stays hidden until it is asked for', () => {
      expect(plain(88, signedIn, { logs: LOG_LINES })).not.toContain('line-39');
      expect(
        plain(88, signedIn, { logs: LOG_LINES, showLogs: true }),
      ).toContain('line-39');
    });

    it('shows the clock time and the scope, and leaves out routine levels', () => {
      const lines = plain(88, signedIn, {
        logs: ['2026-12-09T22:08:23.146Z DEBUG [gsx] GSX patch billing: {}'],
        showLogs: true,
      });

      expect(lines).toContain('  22:08:23 gsx GSX patch billing: {}');
      expect(lines).not.toContain('DEBUG');
      expect(lines).not.toContain('2026-12-09T');
    });

    it('names warnings and errors', () => {
      const lines = plain(88, signedIn, {
        logs: [
          '2026-12-09T22:08:23.146Z WARN  [app] the sim went away',
          '2026-12-09T22:08:24.146Z ERROR [app] sign-out failed',
        ],
        showLogs: true,
      });

      expect(lines).toContain('22:08:23 app warn the sim went away');
      expect(lines).toContain('22:08:24 app error sign-out failed');
    });

    it('passes a line it does not recognise through as it is', () => {
      expect(
        plain(88, signedIn, {
          logs: ['preview frame: connected to nothing'],
          showLogs: true,
        }),
      ).toContain('  preview frame: connected to nothing');
    });

    it('cuts a long line off with an ellipsis', () => {
      const lines = plainLines(88, signedIn, {
        logs: [`2026-12-09T22:08:23.146Z DEBUG [gsx] ${'y'.repeat(200)}`],
        showLogs: true,
      });

      expect(lines.find((line) => line.includes('yyy'))).toMatch(/y… {2}$/);
    });

    it('shows eight lines without a terminal height to fill', () => {
      const lines = plainLines(88, signedIn, {
        logs: LOG_LINES,
        showLogs: true,
      });

      expect(lines.filter((line) => line.includes(' line-'))).toHaveLength(8);
      expect(lines.join('\n')).toContain('line-39');
    });

    it('takes whatever height the terminal has left', () => {
      const lines = plainLines(88, signedIn, {
        rows: 50,
        logs: LOG_LINES,
        showLogs: true,
      });
      const shown = lines.filter((line) => line.includes(' line-')).length;

      expect(lines).toHaveLength(50);
      expect(shown).toBeGreaterThan(20);
      expect(lines.join('\n')).toContain('line-39');
    });

    it('names the file debug mode writes to in its heading', () => {
      const lines = plainLines(88, busy, { logs: LOG_LINES, showLogs: true });
      const rule = lines.find((line) => line.startsWith('─ log ')) ?? '';

      expect(rule).toMatch(
        /─ log ─+ ● recording to C:\\Users\\pilot\\Downloads\\log-09-12-2026-LH455\.txt ─$/,
      );
      expect(lines.join('\n')).not.toContain('every log line goes to');
    });

    it('names only the file when the whole path does not fit', () => {
      const rule =
        plainLines(56, busy, { logs: LOG_LINES, showLogs: true }).find((line) =>
          line.startsWith('─ log '),
        ) ?? '';

      expect(rule).toContain('recording to log-09-12-2026-LH455.txt ─');
    });

    it('says where debug mode writes when there is no room for the log', () => {
      const lines = plain(88, busy, {
        rows: 24,
        logs: LOG_LINES,
        showLogs: true,
      });

      expect(lines).toContain('every log line goes to');
      expect(lines).not.toContain('─ log ');
    });
  });

  describe('the keys', () => {
    it('brackets every key so it can be told from its label', () => {
      expect(plainLines(88).at(-1)).toBe(
        `  [s] sign in · [t] xpndr mode · [c] callsign · [r] refresh · [d] debug · [v] view${' '.repeat(5)}`,
      );
    });

    it('offers signing out once there is a session to end', () => {
      expect(plain(88, signedIn)).toContain('[s] sign out');
    });

    it('offers to stop debug mode while it runs', () => {
      expect(
        plain(88, (status) => status.setDebugLog('C:\\log.txt'), {
          showLogs: true,
        }),
      ).toContain('[d] stop debug');
    });

    it('marks the key brighter than the words around it', () => {
      const line = frame(88).at(-1) ?? '';

      expect(line).toContain('\u001b[96ms\u001b[0m');
      expect(line).toContain('\u001b[2m[\u001b[0m');
    });

    it('wraps onto a second line rather than hiding a key', () => {
      const lines = plainLines(56, signedIn, { rows: 30 });

      expect(lines.slice(-2).join('\n')).toContain('[s] sign out');
      expect(lines.slice(-2).join('\n')).toContain('[v] view');
    });

    it('does not offer quitting as a key to learn', () => {
      expect(plain(88)).not.toContain('ctrl-c');
      expect(plain(88)).not.toContain('quit');
    });

    it('gives way to the prompt while the pilot types', () => {
      const lines = plainLines(88, signedIn, {
        rows: 30,
        prompt: { label: 'callsign', value: 'LH4', hint: 'esc cancels' },
      });

      expect(lines.at(-1)).toContain('callsign › LH4█  esc cancels');
      expect(lines.join('\n')).not.toContain('[s] sign out');
    });
  });

  describe('the simple view', () => {
    function simple(
      mutate?: (status: StatusRegistry) => void,
      options: Options = {},
    ): string[] {
      return plainLines(88, mutate, { ...options, view: 'simple' });
    }

    it('shows the wordmark, then callsign, squawk, mode and tail, in that order', () => {
      const lines = simple((status) => {
        signedIn(status);
        transmitting(status);
      });

      expect(lines.slice(0, 8)).toEqual([
        '',
        `  MYPREFLIGHT · transponder${' '.repeat(53)}v0.3.0  `,
        '',
        `  CALLSIGN    LH455${' '.repeat(69)}`,
        `  SQUAWK      2000${' '.repeat(70)}`,
        `  MODE         MODE C ${' '.repeat(66)}`,
        `  TAIL        SP-LVD${' '.repeat(68)}`,
        '',
      ]);
    });

    it('leaves out the boxes, the links and the pilot', () => {
      const lines = simple(busy).join('\n');

      for (const gone of [
        'XPNDR',
        '─ FLIGHT',
        'GROUND',
        'tracker',
        'Oskar',
        '╭',
      ]) {
        expect(lines).not.toContain(gone);
      }
    });

    it('still asks for what the pilot has to act on', () => {
      const lines = simple(signingIn).join('\n');

      expect(lines).toContain('approve code BCDF-GHJK');
      expect(lines).toContain('[esc] cancel');
    });

    it('says where debug mode writes, and shows only the newest log line', () => {
      const lines = simple(busy, { logs: LOG_LINES, showLogs: true }).join(
        '\n',
      );

      expect(lines).toContain('every log line goes to');
      expect(lines).toContain('line-39');
      expect(lines).not.toContain('line-38');
    });
  });
});

function healthy(status: StatusRegistry): void {
  status.set('simulator', 'connected');
  status.set('adsb', 'waiting-for-flight');
  status.set('api', 'connected');
  status.setTransmitting(true);
}

function title(
  mutate: (status: StatusRegistry) => void = () => undefined,
): string {
  const status = new StatusRegistry();
  mutate(status);

  return renderTitle(status.snapshot());
}

describe('renderTitle', () => {
  it('leads with whatever is broken', () => {
    expect(title()).toBe('simulator disconnected · MyPreflight');
  });

  it('names a connection that turned us away', () => {
    expect(
      title((status) => {
        healthy(status);
        status.set('adsb', 'unauthorised');
      }),
    ).toBe('adsb unauthorised · MyPreflight');
  });

  it('leaves discord off the title however badly it is doing', () => {
    expect(
      title((status) => {
        healthy(status);
        status.set('discord', 'disconnected');
      }),
    ).not.toContain('discord');
  });

  it('treats waiting for a flight as quiet rather than broken', () => {
    expect(title(healthy)).toBe('no flight · MyPreflight');
  });

  it('says so from the tab when transmission is switched off', () => {
    expect(
      title((status) => {
        healthy(status);
        status.setCallsign('SP-LOT');
        status.setTransmitting(false);
      }),
    ).toBe('standby · MyPreflight');
  });

  it('shows the callsign and how much it has sent once flying', () => {
    expect(
      title((status) => {
        healthy(status);
        status.set('adsb', 'connected');
        status.setCallsign('SP-LOT');
        status.recordAcceptedReport(new Date());
        status.recordAcceptedReport(new Date());
      }),
    ).toBe('SP-LOT · 2 sent · MyPreflight');
  });
});
