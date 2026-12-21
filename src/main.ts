import { hostname } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './infrastructure/config/config';
import { envFilePaths, loadEnvFiles } from './infrastructure/config/env-file';
import { type LogSink, Logger, streamSink } from './infrastructure/logger';
import { DebugLog } from './infrastructure/debug-log';
import { Dashboard } from './presentation/tui/dashboard';
import { previewFrame } from './presentation/tui/preview';
import { useUtf8Console } from './infrastructure/platform/console-encoding';
import { Screen } from './presentation/tui/screen';
import { type ServiceName, StatusRegistry } from './application/status';
import { describeError, Supervisor } from './application/supervisor';
import {
  FileTokenStore,
  InMemoryTokenStore,
  SecretTokenStore,
  type TokenStore,
} from './infrastructure/mypreflight/token-store';
import { ConsolePrompt } from './presentation/tui/prompt';
import {
  appDirectory,
  ensureWritable,
  isPackaged,
  resolveStorage,
  type Storage,
} from './infrastructure/platform/paths';
import {
  downloadsDirectory,
  uniquePath,
} from './infrastructure/platform/downloads';
import { secretStoreFor } from './infrastructure/platform/secret-store';
import { SystemBrowser } from './infrastructure/platform/browser';
import type { DownloadArea } from './application/ports/downloads';
import { Downloader } from './infrastructure/github/downloader';
import { Updater } from './application/updater';
import {
  type BrowserSignIn,
  promptForSignIn,
  SIGN_IN_FAULTS,
  signInThroughBrowser,
} from './application/sign-in';
import { isUpdateAvailable, type Release } from './domain/release';
import { ReleaseClient } from './infrastructure/github/release.client';
import {
  NotSignedInError,
  SessionExpiredError,
} from './application/ports/session';
import { FlightTrackerClient } from './infrastructure/mypreflight/client';
import { PublisherUnauthorisedError } from './application/ports/positions';
import { AdsbClient } from './infrastructure/adsb/client';
import { IpcPresenceWriter } from './infrastructure/discord/ipc-presence.writer';
import { isPlausibleCallsign } from './domain/callsign';
import type { FlightStatus } from './domain/flight-status';
import { describeGsxSettings } from './domain/gsx-automation';
import { TransponderSchedule } from './domain/transponder-schedule';
import { PositionQueue } from './domain/position-queue';
import { RatePolicy } from './domain/rate-policy';
import { PositionFeed } from './application/position.feed';
import { GroundServicesFeed } from './application/ground-services.feed';
import { GsxAutomation } from './application/gsx-automation';
import { GroundHandlingPublisher } from './application/ground-handling.publisher';
import {
  TransponderStatusPublisher,
  transponderStatusOf,
} from './application/transponder-status.publisher';
import { TurnaroundServicePublisher } from './application/turnaround-service.publisher';
import { ParkedStandPublisher } from './application/parked-stand.publisher';
import { ProfileRecordingFeed } from './application/profile-recording.feed';
import { ProfileRecorder } from './domain/profile-recording';
import { localFeedOf } from './domain/local-feed';
import { LocalFeedServer } from './presentation/local-feed/server';
import { GsxClient } from './infrastructure/gsx/client';
import { PresenceFeed } from './application/presence.feed';
import {
  PROTOCOL_NAMES,
  SimconnectSource,
} from './infrastructure/sim/simconnect.source';
import {
  NoTray,
  type Tray,
  trayColour,
  trayTooltip,
} from './presentation/tray/tray';
import { openWindowsTray } from './presentation/tray/win32.tray';
import { CAPTURE_FILE_NAME, fileSink } from './infrastructure/gsx/capture';
import { CaptureSession } from './infrastructure/gsx/capture.session';
import { gsxUrl } from './infrastructure/gsx/connection';
import { DesktopShortcutKeeper } from './application/desktop-shortcut';
import { WindowsDesktopShortcuts } from './infrastructure/platform/desktop-shortcut';
import {
  FileShortcutMarker,
  InMemoryShortcutMarker,
  SHORTCUT_MARKER_FILE,
} from './infrastructure/platform/shortcut-marker';
import type { ShortcutMarker } from './application/ports/desktop-shortcut';
import type { ViewPreference } from './application/ports/dashboard-view';
import {
  FileViewPreference,
  InMemoryViewPreference,
  SIMPLE_VIEW_MARKER_FILE,
} from './infrastructure/platform/view-preference';

const SESSION_FILE = 'session.json';

async function bootstrap(): Promise<void> {
  loadEnvFiles(envFilePaths());

  const storage = resolveStorage(appDirectory(), process.env.DATA_DIR);
  const config = loadConfig(process.env, storage.directory);
  const status = new StatusRegistry();

  let logSink: LogSink = streamSink;
  const debugLog = new DebugLog({
    directory: storage.writable ? storage.directory : null,
    callsign: () => {
      const snapshot = status.snapshot();

      return snapshot.service?.callsign ?? snapshot.callsign;
    },
    onPath: (path) => status.setDebugLog(path),
  });
  const logger = new Logger(
    config.logLevel,
    storage.writable ? config.logFilePath : null,
    'app',
    (line) => logSink(line),
    debugLog,
  );
  const supervisor = new Supervisor(logger);

  if (!storage.writable) {
    const complaint =
      `cannot write to ${storage.directory}, so the session and the log are off ` +
      'for this run and nothing is stored anywhere else: move the app to a ' +
      'folder you own, or point DATA_DIR at one';

    status.setStorageFault(complaint);
    logger.warn(complaint);
  }

  if (
    process.platform === 'win32' &&
    !(await useUtf8Console(process.platform))
  ) {
    logger.warn(
      'could not switch the console to UTF-8, box drawing may be mojibake',
    );
  }

  const tokenStore = tokenStoreFor(storage);

  const api = new FlightTrackerClient(config.apiBaseUrl, tokenStore);
  const browserSignIn: BrowserSignIn = {
    api,
    browser: new SystemBrowser(),
    logger,
    deviceName: hostname(),
  };

  const adsbToken = process.env.ADSB_CLIENT_TOKEN ?? '';
  const adsb = new AdsbClient(config.adsbBaseUrl, adsbToken);
  const releases = new ReleaseClient();
  const updater = new Updater(
    new Downloader(),
    status,
    logger.child('update'),
    downloadArea(),
  );

  let latestRelease: Release | null = null;
  let announcedRelease: string | null = null;

  const presenceWriter = new IpcPresenceWriter(
    config.discordApplicationId,
    () => {
      status.set('discord', 'disconnected');
      presenceFeed.forgetPublishedState();
    },
  );

  const positionFeed = new PositionFeed(
    adsb,
    new PositionQueue(config.queueCapacity),
    new RatePolicy(),
    status,
    logger.child('position'),
  );

  const presenceFeed = new PresenceFeed(
    api,
    presenceWriter,
    status,
    logger.child('presence'),
  );

  const groundFeed = new GroundServicesFeed(status, logger.child('gsx'));
  const gsxAutomation = new GsxAutomation(
    api,
    () => groundFeed.services(),
    logger.child('gsx'),
  );
  const groundHandling = new GroundHandlingPublisher(
    api,
    () => groundFeed.services(),
    logger.child('gsx'),
  );
  const turnaroundServices = new TurnaroundServicePublisher(
    api,
    () => groundFeed.services(),
    logger.child('gsx'),
  );
  const parkedStand = new ParkedStandPublisher(api, logger.child('gsx'));
  const profileRecording = new ProfileRecordingFeed(
    api,
    new ProfileRecorder(),
    version(),
    logger.child('profile'),
  );
  let currentFlightId: string | null = null;
  const localFeed =
    config.gsx.enabled && config.localFeed.enabled
      ? new LocalFeedServer({
          port: config.localFeed.port,
          origins: config.localFeed.origins,
          read: () =>
            localFeedOf(
              currentFlightId,
              status.snapshot().groundHandling,
              groundFeed.services(),
            ),
          logger: logger.child('feed'),
        })
      : null;
  const transponderStatus = new TransponderStatusPublisher(
    api,
    () =>
      transponderStatusOf(
        status.snapshot(),
        config.gsx.enabled,
        localFeed?.port() ?? null,
      ),
    logger.child('status'),
  );

  if ((await api.storedSession()) === null) {
    if (process.stdin.isTTY) {
      const signedIn = await promptForSignIn(
        browserSignIn,
        new ConsolePrompt(process.stdin, process.stdout),
      );

      if (!signedIn) {
        logger.warn('not signed in: press s on the dashboard to try again');
      }
    } else {
      logger.warn(
        'no stored session, and no console to ask the pilot to sign in',
      );
    }
  }

  void adsb.verifyToken().then(
    () => {
      status.setFault('adsb', null);
      positionFeed.reportState();
    },
    (error: unknown) => {
      const rejected = error instanceof PublisherUnauthorisedError;
      status.set('adsb', rejected ? 'unauthorised' : 'disconnected');
      status.setFault(
        'adsb',
        rejected
          ? 'the ADS-B client token was rejected; this build cannot publish positions'
          : describeError(error),
      );
      logger.error(`ADS-B token check failed: ${describeError(error)}`);
    },
  );

  const schedule = new TransponderSchedule();

  const applySchedule = (phase: FlightStatus | null): void => {
    const transmit = schedule.decide(phase);

    if (transmit === null || transmit === positionFeed.isTransmitting) {
      return;
    }

    logger.info(
      `flight is ${phase}: the transponder switches itself to ${transmit ? 'MODE C' : 'standby'}`,
    );
    positionFeed.setTransmitting(transmit);
    profileRecording.setTransmitting(transmit);
  };

  let callsignOverride: string | null = null;

  const applyCallsign = (callsign: string | null): void => {
    if (callsignOverride === null) {
      positionFeed.setCurrentFlightCallsign(callsign);
    }
  };

  const overrideCallsign = (callsign: string | null): void => {
    if (callsign !== null && !isPlausibleCallsign(callsign)) {
      logger.warn(
        `${callsign} is not a callsign the ADS-B service will accept: two to twelve letters, digits or hyphens`,
      );

      return;
    }

    callsignOverride = callsign;
    positionFeed.setCurrentFlightCallsign(callsign);

    logger.warn(
      callsign === null
        ? 'callsign override released: following the current flight again'
        : `callsign overridden to ${callsign}: publishing without a MyPreflight flight`,
    );
  };

  const reportedVersions = new Map<ServiceName, string>();

  const readVersion = async (
    name: ServiceName,
    read: () => Promise<string>,
  ): Promise<void> => {
    try {
      const version = await read();
      status.setServiceVersion(name, version);

      if (reportedVersions.get(name) !== version) {
        reportedVersions.set(name, version);
        logger.info(`${name} is running v${version}`);
      }
    } catch (error) {
      logger.debug(
        `could not read the ${name} version: ${describeError(error)}`,
      );
    }
  };

  let gsxSettingsSeen: string | null = null;

  const noteGsxSettings = (seen: string, log: (line: string) => void): void => {
    if (seen !== gsxSettingsSeen) {
      gsxSettingsSeen = seen;
      log(seen);
    }
  };

  const refreshGsxSettings = async (): Promise<void> => {
    try {
      const settings = await api.getGsxSettings();
      gsxAutomation.setSettings(settings);
      groundHandling.setSettings(settings);
      turnaroundServices.setSettings(settings);
      parkedStand.setSettings(settings);
      noteGsxSettings(
        `GSX settings from MyPreflight: ${describeGsxSettings(settings)}`,
        (line) => logger.info(line),
      );
    } catch (error) {
      noteGsxSettings(
        `could not read the GSX settings, so GSX automation keeps its last settings: ${describeError(error)}`,
        (line) => logger.warn(line),
      );
    }
  };

  let flightSeen: string | null = null;

  const pollCurrentFlight = async (): Promise<void> => {
    try {
      const me = await api.getCurrentUser();
      status.setCrew({ name: me.name, email: me.email });

      const flight =
        me.currentFlightId === null
          ? null
          : await api.getFlight(me.currentFlightId);

      const seen =
        flight === null
          ? 'MyPreflight has no current flight for you'
          : `current flight ${flight.callsign} (${flight.id}) is ${flight.status ?? 'in a status this version does not know'}`;

      if (seen !== flightSeen) {
        flightSeen = seen;
        logger.debug(seen);
      }

      status.setService(
        flight === null
          ? null
          : {
              callsign: flight.callsign,
              departure: flight.departure,
              arrival: flight.arrival,
              airframe: flight.airframe,
              registration: flight.registration,
            },
      );
      applyCallsign(flight?.callsign ?? null);
      applySchedule(flight?.status ?? null);
      currentFlightId = flight?.id ?? null;
      groundFeed.setCurrentFlight(flight?.id ?? null);
      gsxAutomation.setFlight(
        flight === null ? null : { id: flight.id, status: flight.status },
      );
      groundHandling.setFlight(flight?.id ?? null);
      turnaroundServices.setFlight(flight?.id ?? null);
      parkedStand.setFlight(
        flight === null ? null : { id: flight.id, status: flight.status },
      );
      transponderStatus.setFlight(flight?.id ?? null);
      profileRecording.setFlight(flight?.id ?? null);

      if (flight !== null && config.gsx.enabled) {
        await refreshGsxSettings();
      }

      await gsxAutomation.evaluate();
      void groundHandling.evaluate();
      void turnaroundServices.evaluate();
      void parkedStand.evaluate();
      void profileRecording.drain();
      status.set('api', 'connected');
      status.setFault('api', null);
    } catch (error) {
      if (
        error instanceof SessionExpiredError ||
        error instanceof NotSignedInError
      ) {
        status.set('api', 'unauthorised');
        status.setFault('api', 'not signed in; press s to sign in');
        status.setCrew(null);
        status.setService(null);
        applyCallsign(null);
        applySchedule(null);
        currentFlightId = null;
        groundFeed.setCurrentFlight(null);
        gsxAutomation.setFlight(null);
        groundHandling.setFlight(null);
        turnaroundServices.setFlight(null);
        parkedStand.setFlight(null);
        transponderStatus.setFlight(null);
        profileRecording.setFlight(null);
      } else {
        status.set('api', 'disconnected');
        status.setFault('api', describeError(error));
        logger.warn(`current flight poll failed: ${describeError(error)}`);
      }
    }
  };

  const viewPreference = viewPreferenceFor(storage);
  const dashboard =
    process.stdout.isTTY === true
      ? new Dashboard(
          new Screen(process.stdout),
          status,
          process.env.APP_VERSION ?? 'dev',
          () => ({
            columns: process.stdout.columns ?? 80,
            rows: process.stdout.rows ?? null,
          }),
          process.stdin,
          await viewPreference.read(),
        )
      : null;

  let signingIn: AbortController | null = null;

  const signIn = (): void => {
    if (signingIn !== null) {
      return;
    }

    const controller = new AbortController();
    signingIn = controller;

    void signInThroughBrowser(
      browserSignIn,
      (code) => status.setSignIn(code),
      controller.signal,
    ).then(async (outcome) => {
      signingIn = null;
      status.setSignIn(null);

      if (outcome === 'signed-in') {
        status.set('api', 'connected');
        status.setFault('api', null);
        dashboard?.revealLogs();
        await pollCurrentFlight();

        return;
      }

      status.set('api', 'unauthorised');
      status.setFault('api', SIGN_IN_FAULTS[outcome]);

      if (outcome !== 'cancelled') {
        dashboard?.revealLogs();
      }
    });
  };

  const cancelSignIn = (): void => {
    signingIn?.abort();
  };

  const signOut = (): void => {
    void api.signOut().then(
      (revoked) => {
        status.set('api', 'unauthorised');
        status.setFault('api', 'signed out; press s to sign in again');
        status.setCrew(null);
        status.setService(null);
        applyCallsign(null);
        applySchedule(null);
        transponderStatus.setFlight(null);
        logger.info('signed out: press s to sign in again');

        if (!revoked) {
          logger.warn(
            'MyPreflight could not be reached, so the session was only forgotten on this PC',
          );
        }

        dashboard?.revealLogs();
      },
      (error: unknown) => {
        logger.error(`sign-out failed: ${describeError(error)}`);
        dashboard?.revealLogs();
      },
    );
  };

  const toggleDebug = (): void => {
    if (debugLog.isEnabled) {
      logger.info('debug mode off');
      debugLog.disable();

      return;
    }

    const path = debugLog.enable();

    if (path === null) {
      logger.warn(
        `debug mode is off: cannot write to ${storage.directory}; move the app to a folder you own, or point DATA_DIR at one`,
      );

      return;
    }

    logger.info(
      `debug mode on: every log line from this run goes to ${path}, a new file each day and flight`,
    );
  };

  const toggleTransmitting = (): void => {
    positionFeed.setTransmitting(!positionFeed.isTransmitting);
    profileRecording.setTransmitting(positionFeed.isTransmitting);
  };

  let refreshing = false;

  const refreshCurrentFlight = (): void => {
    if (refreshing) {
      return;
    }

    refreshing = true;
    logger.info('reading the current flight again');
    void pollCurrentFlight().finally(() => {
      refreshing = false;
    });
  };

  const announceRelease = (release: Release): void => {
    if (
      !isUpdateAvailable(version(), release.version) ||
      announcedRelease === release.version
    ) {
      return;
    }

    announcedRelease = release.version;
    logger.info(
      dashboard === null
        ? `v${release.version} is out: run --download-update to save it to your Downloads folder`
        : `v${release.version} is out: press u to save it to your Downloads folder`,
    );
  };

  const downloadRelease = (): void => {
    if (latestRelease === null) {
      logger.warn('no release has been read from GitHub yet');
      dashboard?.revealLogs();

      return;
    }

    void updater.download(latestRelease);
  };

  const tray: Tray = await openWindowsTray(logger.child('tray'));

  const paintTray = (): void => {
    const snapshot = status.snapshot();
    tray.show(
      trayColour(snapshot),
      trayTooltip(snapshot, process.env.APP_VERSION ?? 'dev'),
    );
  };

  paintTray();

  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) {
      return;
    }

    stopping = true;
    tray.hide();
    dashboard?.stop();
    logSink = streamSink;
    logger.info('shutting down');
    await presenceFeed.clear().catch(() => undefined);
    await presenceWriter.disconnect().catch(() => undefined);
    await supervisor.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  if (dashboard !== null) {
    logSink = (line) => dashboard.append(line);
    dashboard.start({
      onQuit: () => void shutdown(),
      onCallsign: overrideCallsign,
      onSignIn: signIn,
      onCancelSignIn: cancelSignIn,
      onSignOut: signOut,
      onTransmit: toggleTransmitting,
      onRefresh: refreshCurrentFlight,
      onUpdate: downloadRelease,
      onDebug: toggleDebug,
      onView: (view) => {
        void viewPreference.remember(view).catch((error: unknown) => {
          logger.warn(
            `could not remember the ${view} view for the next start: ${describeError(error)}`,
          );
        });
      },
    });
    process.stdout.on('resize', () => dashboard.resize());
  }

  if (config.desktopShortcut && process.platform === 'win32' && isPackaged()) {
    void new DesktopShortcutKeeper(
      new WindowsDesktopShortcuts(),
      shortcutMarkerFor(storage),
      logger.child('shortcut'),
    ).keep(process.execPath, version());
  }

  supervisor.start({
    name: 'simulator',
    run: async (signal) => {
      const source = new SimconnectSource(config.simConnectRemote);
      const closed = new Promise<void>((resolve) => {
        void source
          .connect({
            onSample: (sample) => {
              positionFeed.accept(sample);
              groundFeed.setOnGround(sample.isOnGround);
              parkedStand.setSample(sample);
              void positionFeed.drain();
            },
            onAircraftIdentifier: (identifier) =>
              status.setAircraftIdentifier(identifier),
            onProfileSample: (sample) => {
              profileRecording.accept(sample);
              void profileRecording.drain();
            },
            onSimConditions: (conditions) =>
              profileRecording.noteConditions(conditions),
            onReadingUnavailable: (reading, reason) =>
              logger.warn(
                `${reading} is not recorded on this simulator: ${reason}`,
              ),
            onClosed: () => resolve(),
          })
          .then(
            ({ application, protocol }) => {
              profileRecording.setSimulator(application);
              status.set('simulator', 'connected');
              status.setFault('simulator', null);
              logger.info(
                `simulator connected: ${application} over ${PROTOCOL_NAMES[protocol] ?? protocol}`,
              );
            },
            (error: unknown) => {
              status.setFault(
                'simulator',
                `${describeError(error)} ${simulatorHint()}`,
              );
              logger.warn(
                `simulator connection failed: ${describeError(error)}`,
              );
              resolve();
            },
          );
      });

      signal.addEventListener('abort', () => source.disconnect(), {
        once: true,
      });

      await closed;
      profileRecording.setSimulator(null);
      status.set('simulator', 'disconnected');

      if (!signal.aborted) {
        status.setFault(
          'simulator',
          status.snapshot().faults.simulator ??
            `the simulator closed the connection ${simulatorHint()}`,
        );
      }
    },
  });

  if (config.gsx.enabled) {
    supervisor.start({
      name: 'gsx',
      run: (signal) =>
        new GsxClient(
          {
            host: config.gsx.host,
            port: config.gsx.port,
            logger: logger.child('gsx'),
          },
          {
            onStatus: (gsxStatus) => groundFeed.setStatus(gsxStatus),
            onServices: (services) => {
              groundFeed.accept(services);
              void gsxAutomation.evaluate();
              void groundHandling.evaluate();
              void turnaroundServices.evaluate();
            },
            onStand: (stand) => groundFeed.setStand(stand),
            onParking: (parking) => {
              parkedStand.setParking(parking);
              void parkedStand.evaluate();
            },
          },
        ).run(signal),
    });
  }

  supervisor.start({
    name: 'current-flight',
    run: async (signal) => {
      while (!signal.aborted) {
        await pollCurrentFlight();
        await sleep(config.currentFlightPollIntervalMs);
      }
    },
  });

  if (localFeed !== null) {
    supervisor.start({
      name: 'feed',
      run: (signal) => localFeed.run(signal),
    });
  }

  supervisor.start({
    name: 'transponder-status',
    run: async (signal) => {
      while (!signal.aborted) {
        await transponderStatus.evaluate();
        await sleep(1_000);
      }
    },
  });

  supervisor.start({
    name: 'presence',
    run: async (signal) => {
      while (!signal.aborted) {
        await presenceWriter.connect().then(
          () => status.set('discord', 'connected'),
          () => status.set('discord', 'disconnected'),
        );

        await presenceFeed.tick();
        await sleep(config.presencePollIntervalMs);
      }
    },
  });

  supervisor.start({
    name: 'versions',
    run: async (signal) => {
      while (!signal.aborted) {
        await Promise.all([
          readVersion('api', () => api.version()),
          readVersion('adsb', () => adsb.version()),
          releases.latest().then(
            (release) => {
              latestRelease = release;
              status.setLatestRelease(release.version);
              announceRelease(release);
            },
            (error: unknown) => {
              logger.debug(
                `could not read the latest release: ${describeError(error)}`,
              );
            },
          ),
        ]);
        await sleep(config.versionPollIntervalMs);
      }
    },
  });

  supervisor.start({
    name: 'tray',
    run: async (signal) => {
      while (!signal.aborted) {
        paintTray();
        await sleep(1_000);
      }
    },
  });

  supervisor.start({
    name: 'status',
    run: async (signal) => {
      while (!signal.aborted) {
        logger.info(status.describe());
        await sleep(60_000);
      }
    },
  });
}

function downloadArea(): DownloadArea {
  return {
    directory: () => downloadsDirectory(),
    ensureWritable,
    uniquePath: (directory, fileName) => uniquePath(directory, fileName),
  };
}

function tokenStoreFor(storage: Storage): TokenStore {
  if (!storage.writable) {
    return new InMemoryTokenStore();
  }

  const secrets = secretStoreFor(process.platform, storage.directory);

  return secrets === null
    ? new FileTokenStore(join(storage.directory, SESSION_FILE))
    : new SecretTokenStore(secrets);
}

function viewPreferenceFor(storage: Storage): ViewPreference {
  return storage.writable
    ? new FileViewPreference(join(storage.directory, SIMPLE_VIEW_MARKER_FILE))
    : new InMemoryViewPreference();
}

function shortcutMarkerFor(storage: Storage): ShortcutMarker {
  return storage.writable
    ? new FileShortcutMarker(join(storage.directory, SHORTCUT_MARKER_FILE))
    : new InMemoryShortcutMarker();
}

async function fetchRelease(): Promise<void> {
  const status = new StatusRegistry();
  const logger = new Logger('info', null, 'update');
  const updater = new Updater(new Downloader(), status, logger, downloadArea());
  let release: Release;

  try {
    release = await new ReleaseClient().latest();
  } catch (error) {
    process.stderr.write(
      `could not read the latest release: ${describeError(error)}\n`,
    );
    process.exit(1);
  }

  if (!isUpdateAvailable(version(), release.version)) {
    process.stdout.write(`v${version()} is already the newest release\n`);
    process.exit(0);
  }

  process.exit((await updater.download(release)) === null ? 1 : 0);
}

function simulatorHint(): string {
  return process.env.SIMCONNECT_HOST === undefined ||
    process.env.SIMCONNECT_HOST.trim() === ''
    ? '(start MSFS and load a flight; retrying)'
    : `(check MSFS is running on ${process.env.SIMCONNECT_HOST.trim()}, its SimConnect.xml has an IPv4 block, and the port is open; retrying)`;
}

async function trayCheck(): Promise<void> {
  const failures: string[] = [];
  const tray = await openWindowsTray({
    info: (message) => process.stdout.write(`${message}\n`),
    warn: (message) => {
      failures.push(message);
      process.stdout.write(`${message}\n`);
    },
  });

  if (tray instanceof NoTray) {
    process.stderr.write(
      `tray check failed: no tray was opened${failures.length > 0 ? `: ${failures.join('; ')}` : ''}\n`,
    );
    process.exit(1);
  }

  for (const colour of ['transmitting', 'standby', 'fault'] as const) {
    tray.show(colour, `tray check: ${colour}`);
  }

  tray.hide();

  if (failures.length > 0) {
    process.stderr.write(`tray check failed: ${failures.join('; ')}\n`);
    process.exit(1);
  }

  process.stdout.write('tray check passed: icon added, changed and removed\n');
  process.exit(0);
}

async function gsxCapture(): Promise<void> {
  loadEnvFiles(envFilePaths());

  const storage = resolveStorage(appDirectory(), process.env.DATA_DIR);
  const file = join(storage.directory, CAPTURE_FILE_NAME);
  const say = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };

  if (!storage.writable) {
    process.stderr.write(`cannot write to ${storage.directory}\n`);
    process.exit(1);
  }

  const config = loadConfig(process.env, storage.directory);
  const url = gsxUrl(config.gsx.host, config.gsx.port);

  const session = new CaptureSession({
    url,
    file,
    sink: fileSink(file),
    onClosed: (reason) =>
      say(`GSX closed the connection${reason === '' ? '' : `: ${reason}`}`),
  });

  try {
    await session.start();
  } catch (error: unknown) {
    process.stderr.write(`${describeError(error)}\n`);
    process.exit(1);
  }

  say(`connected to GSX at ${url}`);
  say(`recording to ${file}`);
  say('subscribing, probing, then recording until you press Ctrl+C');
  say('');

  const subscription = await session.subscribe();

  say(`subscribe: ${subscription.message ?? subscription.answer}`);

  await session.probe();

  for (const line of session.report()) {
    say(line);
  }

  const finish = (): void => {
    session.stop();
    say('');

    for (const line of session.report()) {
      say(line);
    }

    process.exit(0);
  };

  process.on('SIGINT', finish);
  process.on('SIGTERM', finish);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const version = (): string => process.env.APP_VERSION ?? 'dev';

if (process.argv.includes('--version')) {
  process.stdout.write(`${version()}\n`);
} else if (process.argv.includes('--download-update')) {
  void fetchRelease();
} else if (process.argv.includes('--tray-check')) {
  void trayCheck();
} else if (process.argv.includes('--gsx-capture')) {
  void useUtf8Console(process.platform).then(() => gsxCapture());
} else if (process.argv.includes('--print-frame')) {
  void useUtf8Console(process.platform).then(() => {
    process.stdout.write(
      `${previewFrame(version(), process.argv.includes('--simple') ? 'simple' : 'rich')}\n`,
    );
  });
} else {
  void bootstrap().catch((error: unknown) => {
    process.stderr.write(`failed to start: ${describeError(error)}\n`);
    process.exit(1);
  });
}
