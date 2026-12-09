import type { DashboardView } from '../../application/ports/dashboard-view';
import type {
  ConnectionName,
  ConnectionState,
  CurrentService,
  ServiceAirport,
  ServiceName,
  StatusSnapshot,
} from '../../application/status';
import type { GroundService, ServiceState } from '../../domain/ground-services';
import { isUpdateAvailable } from '../../domain/release';
import {
  amber,
  bold,
  brightCyan,
  cyan,
  dim,
  ellipsize,
  green,
  grey,
  red,
  reverse,
  type Style,
  toVisibleWidth,
  visibleWidth,
} from './style';

export const MIN_COLUMNS = 24;
export const LOG_ROWS = 8;
export const BAR_COLUMNS = 56;

const TITLE_SUFFIX = 'MyPreflight';

const TITLE_CRITICAL: ConnectionName[] = ['simulator', 'adsb', 'api'];
const TITLE_BROKEN: ConnectionState[] = ['disconnected', 'unauthorised'];

const MARKERS: Record<ConnectionState, string> = {
  connected: '●',
  disconnected: '○',
  unauthorised: '!',
  'waiting-for-flight': '~',
  standby: '◌',
};

const MARKER_COLOURS: Record<ConnectionState, Style> = {
  connected: green,
  disconnected: red,
  unauthorised: amber,
  'waiting-for-flight': cyan,
  standby: dim,
};

const STATE_WORDS: Record<ConnectionState, string> = {
  connected: '',
  disconnected: 'offline',
  unauthorised: 'unauthorised',
  'waiting-for-flight': 'waiting',
  standby: 'standby',
};

type Link = {
  name: ConnectionName;
  label: string;
  service: ServiceName | null;
};

const LINKS: Link[] = [
  { name: 'simulator', label: 'sim', service: null },
  { name: 'api', label: 'tracker', service: 'api' },
  { name: 'adsb', label: 'adsb', service: 'adsb' },
  { name: 'discord', label: 'discord', service: null },
];

export function marker(state: ConnectionState): string {
  return MARKER_COLOURS[state](MARKERS[state]);
}

export type FramePrompt = {
  label: string;
  value: string;
  hint: string;
};

export type FrameInput = {
  status: StatusSnapshot;
  version: string;
  columns: number;
  rows: number | null;
  view: DashboardView;
  logs: string[];
  showLogs: boolean;
  prompt: FramePrompt | null;
};

export function renderFrame(input: FrameInput): string[] {
  const width = Math.max(input.columns, MIN_COLUMNS);

  return input.view === 'simple' ? simple(input, width) : rich(input, width);
}

export function renderTitle(status: StatusSnapshot): string {
  const broken = TITLE_CRITICAL.find((name) =>
    TITLE_BROKEN.includes(status.connections[name]),
  );

  if (broken !== undefined) {
    return `${broken} ${status.connections[broken]} · ${TITLE_SUFFIX}`;
  }

  if (!status.transmitting) {
    return `standby · ${TITLE_SUFFIX}`;
  }

  if (status.callsign === null) {
    return `no flight · ${TITLE_SUFFIX}`;
  }

  return `${status.callsign} · ${status.publishedCount} sent · ${TITLE_SUFFIX}`;
}

function rich(input: FrameInput, width: number): string[] {
  const bottom = footer(input, width);

  if (!input.showLogs) {
    return assemble(richTop(input, width, true), [], bottom, input.rows);
  }

  const top = richTop(input, width, false);
  const room =
    input.rows === null
      ? LOG_ROWS
      : input.rows - bottom.length - top.length - 2;

  if (room < 1) {
    return assemble(richTop(input, width, true), [], bottom, input.rows);
  }

  return assemble(top, logPane(input, width, room), bottom, input.rows);
}

function richTop(input: FrameInput, width: number, debug: boolean): string[] {
  const { status, version } = input;

  return [
    '',
    header(input, width, true),
    ...links(status, width),
    '',
    ...box('XPNDR', (room) => transponder(status, room))(width),
    ...box('FLIGHT', (room) => flight(status, room))(width),
    ...ground(status, width),
    '',
    ...notices(status, version, width, debug),
  ];
}

function simple(input: FrameInput, width: number): string[] {
  const { status, version } = input;
  const top = [
    '',
    header(input, width, false),
    '',
    ...readings(status).map((cell) =>
      indent(`${dim(cell.label.toUpperCase().padEnd(12))}${cell.value}`, width),
    ),
    '',
    ...notices(status, version, width, true),
    ...(input.showLogs ? latestLog(input.logs, width) : []),
  ];

  return assemble(top, [], footer(input, width), input.rows);
}

function assemble(
  top: string[],
  pane: string[],
  bottom: string[],
  rows: number | null,
): string[] {
  const body = pane.length === 0 ? top : [...top, ...pane, ''];

  if (rows === null) {
    return [...body, ...bottom];
  }

  const space = rows - bottom.length;

  if (space <= 0) {
    return bottom.slice(-Math.max(rows, 1));
  }

  const fitted =
    body.length > space
      ? body.slice(0, space)
      : [...body, ...Array.from({ length: space - body.length }, () => '')];

  return [...fitted, ...bottom];
}

function header(input: FrameInput, width: number, withCrew: boolean): string {
  const { status, version } = input;
  const name = `${bold('MYPREFLIGHT')} ${dim('·')} ${grey('transponder')}`;
  const release = releaseTag(status, version);
  const who = status.crew === null ? dim('not signed in') : status.crew.name;
  const tags = withCrew
    ? [`${who} ${dim('·')} ${release}`, release]
    : [release];

  return indent(spread(name, tags, width - 4), width);
}

function releaseTag(status: StatusSnapshot, version: string): string {
  const tag = dim(`v${version}`);
  const { update, latestRelease } = status;
  const after = (text: string): string => `${tag} ${dim('·')} ${text}`;

  if (update.phase === 'downloading') {
    return after(
      amber(`downloading ${share(update.receivedBytes, update.totalBytes)}`),
    );
  }

  if (update.phase === 'saved') {
    return after(green('update saved'));
  }

  return isUpdateAvailable(version, latestRelease)
    ? after(amber(`v${latestRelease} is out`))
    : tag;
}

function spread(left: string, rights: string[], room: number): string {
  const right = rights.find(
    (candidate) => visibleWidth(left) + 1 + visibleWidth(candidate) <= room,
  );

  if (right === undefined) {
    return left;
  }

  const gap = room - visibleWidth(left) - visibleWidth(right);

  return `${left}${' '.repeat(gap)}${right}`;
}

function links(status: StatusSnapshot, width: number): string[] {
  const items = LINKS.map((each) => link(status, each));
  const presence = `presence ${publishing(status) ? green('on') : dim('off')}`;
  const room = width - 4;
  const line = items.join('   ');

  if (visibleWidth(line) + 3 + visibleWidth(presence) <= room) {
    return [indent(spread(line, [presence], room), width)];
  }

  return flow([...items, presence], room, '   ').map((each) =>
    indent(each, width),
  );
}

function link(status: StatusSnapshot, each: Link): string {
  const state = status.connections[each.name];
  const word = STATE_WORDS[state];
  const version =
    each.service === null ? null : status.serviceVersions[each.service];

  return [
    marker(state),
    each.label,
    word === '' ? null : MARKER_COLOURS[state](word),
    version === null ? null : dim(version),
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
}

function publishing(status: StatusSnapshot): boolean {
  return status.presenceState !== null || status.presenceDetails !== null;
}

type Cell = {
  label: string;
  value: string;
};

const READOUT_GAP = 4;
const ROW_LABEL_WIDTH = 13;

function readings(status: StatusSnapshot): Cell[] {
  return [
    { label: 'callsign', value: reading(status.callsign) },
    { label: 'squawk', value: reading(status.squawk) },
    { label: 'mode', value: mode(status) },
    { label: 'tail', value: reading(status.aircraftIdentifier) },
  ];
}

function transponder(status: StatusSnapshot, room: number): string[] {
  const cells = [
    ...readings(status),
    {
      label: 'GS',
      value:
        status.groundSpeedKt === null
          ? dim('—')
          : bold(`${Math.round(status.groundSpeedKt)} kt`),
    },
    { label: 'last report', value: lastCall(status.lastAcceptedReportAt) },
  ];

  return (
    readout(cells, room) ??
    cells.map(
      (cell) => `${dim(cell.label.padEnd(ROW_LABEL_WIDTH))}${cell.value}`,
    )
  );
}

function readout(cells: Cell[], room: number): string[] | null {
  const widths = cells.map((cell) =>
    Math.max(visibleWidth(cell.value), cell.label.length),
  );
  const total =
    widths.reduce((sum, each) => sum + each, 0) +
    READOUT_GAP * (cells.length - 1);

  if (total > room) {
    return null;
  }

  const line = (pick: (cell: Cell) => string): string =>
    cells
      .map((cell, index) =>
        index === cells.length - 1
          ? pick(cell)
          : pad(pick(cell), (widths[index] ?? 0) + READOUT_GAP),
      )
      .join('');

  return [line((cell) => cell.value), line((cell) => dim(cell.label))];
}

function mode(status: StatusSnapshot): string {
  return status.transmitting
    ? reverse(green(' MODE C '))
    : reverse(grey(' STBY '));
}

function reading(value: string | null): string {
  return value === null ? dim('—') : bold(value);
}

function lastCall(at: Date | null): string {
  if (at === null) {
    return dim('—');
  }

  const two = (value: number): string => String(value).padStart(2, '0');

  return bold(
    `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}z`,
  );
}

function flight(status: StatusSnapshot, room: number): string[] {
  const { service } = status;
  const discord = presence(status);
  const rows =
    service === null
      ? [dim('no current flight')]
      : [
          fitting(
            [true, false].map(
              (withNames) =>
                `${bold(service.callsign)}   ${route(service, withNames)}`,
            ),
            room,
          ),
          `${dim('airframe')} ${reading(service.airframe)}   ${dim('tail')} ${reading(service.registration)}`,
        ];

  return discord === null ? rows : [...rows, discord];
}

function fitting(candidates: string[], room: number): string {
  return (
    candidates.find((candidate) => visibleWidth(candidate) <= room) ??
    candidates.at(-1) ??
    ''
  );
}

function route(service: CurrentService, withNames: boolean): string {
  return (
    `${airport(service.departure, withNames)} ${dim('→')} ` +
    `${airport(service.arrival, withNames)}`
  );
}

function airport(place: ServiceAirport | null, withName: boolean): string {
  const code = place?.iata ?? place?.icao ?? null;

  if (place === null || code === null) {
    return dim('—');
  }

  return withName && place.name !== null
    ? `${bold(code)} ${place.name}`
    : bold(code);
}

function presence(status: StatusSnapshot): string | null {
  const parts = [status.presenceDetails, status.presenceState].filter(
    (part): part is string => part !== null,
  );

  return parts.length === 0
    ? null
    : `${dim('discord')}  ${parts.join(dim(' · '))}`;
}

const SERVICE_LABEL_WIDTH = 12;
const STATE_WIDTH = 9;
const BAR_WIDTH = 8;

const SERVICE_STATES: Record<ServiceState, string> = {
  requestable: 'READY',
  requested: 'CALLED',
  performing: 'RUNNING',
  completed: 'DONE',
  bypassed: 'SKIPPED',
};

const SERVICE_COLOURS: Record<ServiceState, Style> = {
  requestable: dim,
  requested: cyan,
  performing: green,
  completed: grey,
  bypassed: amber,
};

function ground(status: StatusSnapshot, width: number): string[] {
  if (status.groundServices.length === 0) {
    return [];
  }

  return box(
    'GROUND',
    (room) => {
      const bars = room >= BAR_COLUMNS;

      return status.groundServices.map((service) => serviceRow(service, bars));
    },
    standName(status),
  )(width);
}

function standName(status: StatusSnapshot): string | null {
  const { airport: icao, parking } = status.stand;
  const stand = parking === null ? null : (parking.split('|').at(-1) ?? null);
  const parts = [icao, stand].filter((part): part is string => part !== null);

  return parts.length === 0 ? null : parts.join(' · ');
}

function serviceRow(service: GroundService, bars: boolean): string {
  const name = service.id.padEnd(SERVICE_LABEL_WIDTH);
  const state = pad(serviceState(service.state), STATE_WIDTH);
  const bar = bars ? pad(progressBar(service), BAR_WIDTH + 2) : '';
  const detail = serviceDetail(service);

  return detail === ''
    ? `${name}${serviceState(service.state)}`
    : `${name}${state}${bar}${dim(detail)}`;
}

function serviceState(state: ServiceState | null): string {
  return state === null
    ? dim('—')
    : SERVICE_COLOURS[state](SERVICE_STATES[state]);
}

function progressBar(service: GroundService): string {
  const done = progress(service);

  if (done === null) {
    return '';
  }

  const filled = Math.round(done * BAR_WIDTH);
  const colour = service.state === null ? dim : SERVICE_COLOURS[service.state];

  return `${colour('█'.repeat(filled))}${dim('░'.repeat(BAR_WIDTH - filled))}`;
}

function progress(service: GroundService): number | null {
  const shares: number[] = [];

  if (service.passengers !== null && service.passengers.total > 0) {
    shares.push(service.passengers.done / service.passengers.total);
  }

  if (service.bagsPercent !== null) {
    shares.push(service.bagsPercent / 100);
  }

  for (const hold of service.cargo) {
    if (hold.total > 0) {
      shares.push(hold.done / hold.total);
    }
  }

  if (service.fuel !== null && (service.fuel.aircraftTotal ?? 0) > 0) {
    shares.push(service.fuel.loaded / (service.fuel.aircraftTotal ?? 1));
  }

  return shares.length === 0
    ? null
    : Math.min(Math.max(Math.min(...shares), 0), 1);
}

function serviceDetail(service: GroundService): string {
  const parts: string[] = [];

  if (service.passengers !== null) {
    parts.push(`${service.passengers.done}/${service.passengers.total} pax`);
  }

  if (service.fuel !== null) {
    parts.push(`${service.fuel.loaded} ${service.fuel.unit} loaded`);
  }

  if (service.bagsPercent !== null) {
    parts.push(`bags ${service.bagsPercent}%`);
  }

  for (const hold of service.cargo) {
    parts.push(`${hold.hold} ${hold.done}/${hold.total} ${hold.unit}`);
  }

  if (parts.length === 0 && service.phase !== null) {
    parts.push(service.phase);
  }

  return parts.join(' · ');
}

function box(
  title: string,
  rows: (room: number) => string[],
  meta: string | null = null,
): (width: number) => string[] {
  return (width) => {
    const inner = width - 2;
    const room = Math.max(inner - 2, 0);

    return [
      `${dim('╭')}${heading(title, meta, inner)}${dim('╮')}`,
      ...rows(room).map(
        (row) =>
          `${dim('│')}${toVisibleWidth(` ${ellipsize(row, room)}`, inner)}${dim('│')}`,
      ),
      dim(`╰${'─'.repeat(Math.max(inner, 0))}╯`),
    ];
  };
}

function heading(title: string, meta: string | null, inner: number): string {
  const head = `${dim('─')} ${bold(title)} `;
  const tail = meta === null ? '' : ` ${dim(meta)} ${dim('─')}`;

  if (visibleWidth(head) + visibleWidth(tail) + 1 <= inner) {
    return `${head}${dim('─'.repeat(inner - visibleWidth(head) - visibleWidth(tail)))}${tail}`;
  }

  return visibleWidth(head) > inner
    ? toVisibleWidth(head, inner)
    : `${head}${dim('─'.repeat(inner - visibleWidth(head)))}`;
}

function pad(text: string, width: number): string {
  return `${text}${' '.repeat(Math.max(width - visibleWidth(text), 0))}`;
}

function flow(items: string[], room: number, separator: string): string[] {
  const lines: string[] = [];
  let line = '';

  for (const item of items) {
    if (line === '') {
      line = item;
    } else if (
      visibleWidth(line) + visibleWidth(separator) + visibleWidth(item) <=
      room
    ) {
      line = `${line}${separator}${item}`;
    } else {
      lines.push(line);
      line = item;
    }
  }

  return line === '' ? lines : [...lines, line];
}

const LOG_LINE =
  /^\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})\.\d+Z (DEBUG|INFO|WARN|ERROR) +\[([^\]]+)\] (.*)$/;

const LEVEL_TAGS: Record<string, () => string> = {
  WARN: () => `${amber('warn')} `,
  ERROR: () => `${red('error')} `,
};

function logLine(line: string): string {
  const found = LOG_LINE.exec(line);

  if (found === null) {
    return line;
  }

  const [, time = '', level = '', scope = '', message = ''] = found;

  return `${dim(time)} ${grey(scope)} ${LEVEL_TAGS[level]?.() ?? ''}${message}`;
}

function logPane(input: FrameInput, width: number, rows: number): string[] {
  const recent = input.logs.slice(-rows);
  const padding = Array.from({ length: rows - recent.length }, () => '');

  return [
    logRule(input.status.debugLog, width),
    ...recent.map((line) => indent(ellipsize(logLine(line), width - 4), width)),
    ...padding,
  ];
}

function logRule(debugLog: string | null, width: number): string {
  const head = `${dim('─')} ${bold('log')} `;
  const tails =
    debugLog === null
      ? ['']
      : [debugLog, debugLog.split(/[\\/]/).at(-1) ?? debugLog].map(
          (file) => ` ${amber('●')} recording to ${file} ${dim('─')}`,
        );
  const tail =
    tails.find(
      (candidate) => visibleWidth(head) + visibleWidth(candidate) + 1 <= width,
    ) ?? '';
  const rule = width - visibleWidth(head) - visibleWidth(tail);

  return rule < 0
    ? toVisibleWidth(head, width)
    : `${head}${dim('─'.repeat(rule))}${tail}`;
}

function latestLog(logs: string[], width: number): string[] {
  const last = logs.at(-1);

  return last === undefined
    ? []
    : [indent(ellipsize(logLine(last), width - 4), width), ''];
}

function footer(input: FrameInput, width: number): string[] {
  if (input.prompt !== null) {
    return [edge(promptLine(input.prompt), width)];
  }

  return flow(keys(input), width - 4, dim(' · ')).map((line) =>
    edge(line, width),
  );
}

function edge(text: string, width: number): string {
  return toVisibleWidth(`  ${text}`, width - 1);
}

function promptLine(prompt: FramePrompt): string {
  return `${prompt.label} › ${bold(prompt.value)}${cyan('█')}  ${dim(prompt.hint)}`;
}

function key(letter: string, label: string, enabled = true): string {
  return enabled
    ? // Three levels: the brackets barely there, the letter the one bright thing
      `${dim('[')}${brightCyan(letter)}${dim(']')} ${grey(label)}`
    : dim(`[${letter}] ${label}`);
}

function keys(input: FrameInput): string[] {
  const { status } = input;
  const signedIn = status.crew !== null;

  return [
    signedIn
      ? // Signing out mid-transmission would strand a flight halfway through
        key('s', 'sign out', !status.transmitting)
      : status.signIn === null
        ? key('s', 'sign in')
        : key('esc', 'cancel'),
    key('t', 'xpndr mode'),
    key('c', 'callsign'),
    key('r', 'refresh'),
    key('d', status.debugLog === null ? 'debug' : 'stop debug'),
    key('v', 'view'),
  ];
}

function indent(text: string, width: number): string {
  return toVisibleWidth(`  ${text}`, width);
}

const FAULT_ORDER: ConnectionName[] = ['simulator', 'api', 'adsb', 'discord'];

const UPDATE_KEY = 'u';

function notices(
  status: StatusSnapshot,
  version: string,
  width: number,
  withDebug: boolean,
): string[] {
  const blocks: string[][] = [];

  if (status.signIn !== null) {
    blocks.push(
      annotation(
        cyan('>'),
        'sign in',
        `approve code ${status.signIn.userCode} at ${status.signIn.verificationUri}`,
        width,
      ),
    );
  }

  if (status.storageFault !== null) {
    blocks.push(
      annotation(reverse(red('!')), 'storage', status.storageFault, width),
    );
  }

  if (withDebug && status.debugLog !== null) {
    blocks.push(
      annotation(
        amber('●'),
        'debug',
        `every log line goes to ${status.debugLog} — press [d] to stop`,
        width,
      ),
    );
  }

  const name = FAULT_ORDER.find(
    (each) =>
      status.faults[each] !== null &&
      !(each === 'api' && status.signIn !== null),
  );

  if (name !== undefined) {
    blocks.push(
      annotation(reverse(red('!')), name, status.faults[name] ?? '', width),
    );
  }

  const update = updateNotice(status, version);

  if (update !== null) {
    blocks.push(annotation(update.marker, 'update', update.text, width));
  }

  return blocks.flatMap((block) => [...block, '']);
}

function share(receivedBytes: number, totalBytes: number | null): string {
  return totalBytes === null || totalBytes === 0
    ? megabytes(receivedBytes)
    : `${Math.floor((receivedBytes / totalBytes) * 100)}%`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)}MB`;
}

function updateNotice(
  status: StatusSnapshot,
  version: string,
): { marker: string; text: string } | null {
  const { update, latestRelease } = status;

  if (update.phase === 'downloading') {
    return {
      marker: amber('v'),
      text:
        `downloading v${latestRelease ?? '?'} — ` +
        `${share(update.receivedBytes, update.totalBytes)} of ${megabytes(update.totalBytes ?? update.receivedBytes)}`,
    };
  }

  if (update.phase === 'saved') {
    return {
      marker: green('*'),
      text: `saved to ${update.path} — quit the app and swap the executable for it`,
    };
  }

  if (update.phase === 'failed') {
    return {
      marker: amber('!'),
      text: `${update.reason} — press [${UPDATE_KEY}] to try again`,
    };
  }

  return isUpdateAvailable(version, latestRelease)
    ? {
        marker: amber('^'),
        text: `v${latestRelease} is out — press [${UPDATE_KEY}] to save it to your Downloads folder`,
      }
    : null;
}

function annotation(
  marker: string,
  name: string,
  message: string,
  width: number,
): string[] {
  const label = `${marker} ${bold(name)} ${dim('—')} `;
  const gutter = visibleWidth(label);
  const room = Math.max(width - 4 - gutter, MIN_FAULT_ROOM);

  return wrap(message, room).map((line, row) =>
    indent(
      row === 0 ? `${label}${line}` : `${' '.repeat(gutter)}${line}`,
      width,
    ),
  );
}

const MAX_FAULT_ROWS = 3;
const MIN_FAULT_ROOM = 16;

function wrap(text: string, room: number): string[] {
  const lines: string[] = [];
  let line = '';

  for (const word of text.split(/\s+/).filter((part) => part !== '')) {
    for (const piece of split(word, room)) {
      if (line === '') {
        line = piece;
      } else if (line.length + 1 + piece.length <= room) {
        line = `${line} ${piece}`;
      } else {
        lines.push(line);
        line = piece;
      }
    }
  }

  if (line !== '') {
    lines.push(line);
  }

  if (lines.length <= MAX_FAULT_ROWS) {
    return lines.length === 0 ? [''] : lines;
  }

  const kept = lines.slice(0, MAX_FAULT_ROWS);
  kept[MAX_FAULT_ROWS - 1] =
    `${(kept[MAX_FAULT_ROWS - 1] ?? '').slice(0, Math.max(room - 2, 1))}…`;

  return kept;
}

function split(word: string, room: number): string[] {
  if (word.length <= room) {
    return [word];
  }

  const pieces: string[] = [];

  for (let at = 0; at < word.length; at += room) {
    pieces.push(word.slice(at, at + room));
  }

  return pieces;
}
