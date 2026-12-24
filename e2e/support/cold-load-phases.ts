/**
 * Where a cold load's time goes (M7 gate item 8 on CI, docs/DECISIONS.md "M7 cold load on CI").
 *
 * `coldLoads` (`./cold-load.ts`) times one number: `page.goto` to "Keys <count>" and the first key
 * row. That number read ~900 ms on an M4 Pro and 2.3-2.9 s on GitHub's runner, and one number
 * cannot say whether the panel or the emulator spent the difference. This module breaks the same
 * load into phases, on the same page, without touching the product:
 *
 * - IN THE PAGE (an init script, so it is there before the first byte of the app): the navigation
 *   entry (TTFB, DOMContentLoaded), the last script's arrival, a MutationObserver that stamps when
 *   the app first mounts, when the topbar heading first exists, when it first reads
 *   "Keys <count>", and when the first key row's checkbox exists, and every long task.
 * - OVER CDP (the Chrome DevTools Protocol, the same session Playwright drives): every request to
 *   the Auth and Firestore emulators with its send time, response headers, first and last byte and
 *   size, so the Firestore watch stream's "asked" and "answered" are separate stamps; and the
 *   renderer's own counters (`Performance.getMetrics`: script, task, layout, style time).
 * - OPTIONALLY (`TMS_E2E_COLD_PROFILE=1`) a sampled CPU profile of the renderer, summarised by
 *   window: how busy the main thread was, and in what, between the stamps above.
 *
 * Every time is in ms from the navigation's first request, on the browser's monotonic clock. The
 * in-page stamps are `performance.now()`, whose zero is the navigation start, a few ms before the
 * document request; close enough to compare phases, and stated here so nobody adds them as if
 * they were one clock.
 *
 * CPU THROTTLING (`TMS_E2E_COLD_CPU_THROTTLE=<rate>`) is `Emulation.setCPUThrottlingRate`: it slows
 * the RENDERER only, never the emulator. That is the lever that separates the two on one machine:
 * if a throttled local run reproduces CI's number, the client is what is slow; if it does not, the
 * difference lives outside the browser.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import type { CDPSession, Page } from 'playwright/test';

/** One request to an emulator, as the network saw it. */
export interface EmulatorRequest {
  service: 'auth' | 'firestore';
  /** A short label: the RPC (`accounts:lookup`, `Listen`, `Write`) and, for a channel, its leg. */
  label: string;
  method: string;
  start: number;
  headers: number | null;
  firstByte: number | null;
  /** When 90% of the response's bytes had arrived. */
  byte90: number | null;
  lastByte: number | null;
  bytes: number;
  /** A POST on the Listen channel that carried `addTarget`: a query being asked. */
  addTarget: boolean;
  /** ... and that query is the keys collection's (`collectionId: keys`). */
  keysTarget: boolean;
  /** How many keys-collection targets the POST added (one channel POST can carry several). */
  keysTargets: number;
}

export interface LongTask {
  start: number;
  duration: number;
}

export interface CpuWindow {
  name: string;
  from: number;
  to: number;
  busy: number;
  /** Self time by frame. */
  top: string[];
  /** Inclusive time by frame (a frame counted once per sample, however deep it recurs). */
  inclusive: string[];
}

export interface Phases {
  ttfb: number;
  domContentLoaded: number;
  lastScript: number;
  appMounted: number | null;
  headingShown: number | null;
  /** The v2 routes' Suspense fallback ("Opening page") and the Keys page's own skeleton. */
  pageFallback: number | null;
  keysSkeleton: number | null;
  countShown: number | null;
  rowShown: number | null;
  /** The animation frame after both were in the DOM: the page's own "it is on screen". */
  framed: number | null;
  /** `page.goto` to Playwright seeing both, the number `coldLoads` holds to the budget. */
  observed: number;
  requests: EmulatorRequest[];
  longTasks: LongTask[];
  /** Renderer counters, ms: `ScriptDuration`, `TaskDuration`, `LayoutDuration`, `RecalcStyleDuration`. */
  metrics: Record<string, number>;
  cpu: CpuWindow[];
}

interface InPage {
  ttfb: number;
  domContentLoaded: number;
  lastScript: number;
  appMounted: number | null;
  headingShown: number | null;
  pageFallback: number | null;
  keysSkeleton: number | null;
  countShown: number | null;
  rowShown: number | null;
  framed: number | null;
  longTasks: LongTask[];
}

/** The page half: installed before the app's first byte, read after the row is seen. */
function installMarks(): void {
  type Marks = {
    appMounted: number | null;
    headingShown: number | null;
    pageFallback: number | null;
    keysSkeleton: number | null;
    countShown: number | null;
    rowShown: number | null;
    framed: number | null;
    longTasks: { start: number; duration: number }[];
  };
  const marks: Marks = {
    appMounted: null,
    headingShown: null,
    pageFallback: null,
    keysSkeleton: null,
    countShown: null,
    rowShown: null,
    framed: null,
    longTasks: [],
  };
  (window as unknown as { __tmsColdLoad: Marks }).__tmsColdLoad = marks;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        marks.longTasks.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // Not every frame supports it; the main frame in Chromium does.
  }
  const check = () => {
    const now = performance.now();
    const root = document.getElementById('root');
    if (marks.appMounted === null && root !== null && root.childElementCount > 0) {
      marks.appMounted = now;
    }
    // The two placeholders on the way: a lazy page's Suspense fallback, then the Keys skeleton.
    if (marks.pageFallback === null || marks.keysSkeleton === null) {
      for (const status of document.querySelectorAll('[role="status"]')) {
        const text = status.textContent.trim();
        if (marks.pageFallback === null && text === 'Opening page') marks.pageFallback = now;
        if (marks.keysSkeleton === null && text === 'Loading keys') marks.keysSkeleton = now;
      }
    }
    const heading = document.querySelector('h1');
    if (heading !== null) {
      if (marks.headingShown === null) marks.headingShown = now;
      if (marks.countShown === null && /^Keys [1-9]/.test(heading.textContent.trim())) {
        marks.countShown = now;
      }
    }
    if (marks.rowShown === null) {
      // A KEY row: the header row's "Select all keys shown" also starts with "Select ".
      const box = document.querySelector(
        '[role="row"] input[type="checkbox"][aria-label^="Select "]:not([aria-label="Select all keys shown"])',
      );
      if (box !== null && box.checkVisibility()) marks.rowShown = now;
    }
    const done = marks.countShown !== null && marks.rowShown !== null;
    // The frame that carries both: stamped at the start of the next animation frame.
    if (done) {
      requestAnimationFrame(() => {
        marks.framed = performance.now();
      });
    }
    return done;
  };
  const observer = new MutationObserver(() => {
    if (check()) observer.disconnect();
  });
  const start = () => {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  };
  if (document.documentElement !== null) start();
  else document.addEventListener('readystatechange', start, { once: true });
}

function readMarks(): InPage {
  const marks = (
    window as unknown as {
      __tmsColdLoad?: Omit<InPage, 'ttfb' | 'domContentLoaded' | 'lastScript'>;
    }
  ).__tmsColdLoad;
  const navigation = performance.getEntriesByType('navigation')[0] as
    PerformanceNavigationTiming | undefined;
  const scripts = performance
    .getEntriesByType('resource')
    .filter((entry) => (entry as PerformanceResourceTiming).initiatorType === 'script')
    .map((entry) => (entry as PerformanceResourceTiming).responseEnd);
  return {
    ttfb: Math.round(navigation?.responseStart ?? -1),
    domContentLoaded: Math.round(navigation?.domContentLoadedEventEnd ?? -1),
    lastScript: Math.round(Math.max(0, ...scripts)),
    appMounted: marks?.appMounted ?? null,
    headingShown: marks?.headingShown ?? null,
    pageFallback: marks?.pageFallback ?? null,
    keysSkeleton: marks?.keysSkeleton ?? null,
    countShown: marks?.countShown ?? null,
    rowShown: marks?.rowShown ?? null,
    framed: marks?.framed ?? null,
    longTasks: (marks?.longTasks ?? []).map((t) => ({
      start: Math.round(t.start),
      duration: Math.round(t.duration),
    })),
  };
}

interface Tracked {
  request: EmulatorRequest;
  chunks: { at: number; bytes: number }[];
}

interface CpuProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}
interface CpuProfile {
  nodes: CpuProfileNode[];
  startTime: number;
  samples: number[];
  timeDeltas: number[];
}

/** Ports from the e2e runner (`scripts/e2e.mjs`); the defaults are the emulators' own. */
function emulatorPorts(): { auth: string; firestore: string } {
  return {
    auth: process.env.TMS_E2E_AUTH_PORT ?? '9099',
    firestore: process.env.TMS_E2E_FIRESTORE_PORT ?? '8080',
  };
}

function labelOf(url: URL, service: 'auth' | 'firestore'): string {
  if (service === 'auth') return url.pathname.split('/').pop() ?? url.pathname;
  const rpc = /Firestore\/(\w+)\/channel/.exec(url.pathname)?.[1] ?? url.pathname;
  const rid = url.searchParams.get('RID');
  const type = url.searchParams.get('TYPE');
  return `${rpc}${rid === 'rpc' ? ' stream' : type === 'terminate' ? ' close' : ''}`;
}

/** The CPU throttle a run asks for: `TMS_E2E_COLD_CPU_THROTTLE`, 1 (none) when unset. */
export function cpuThrottleRate(): number {
  const rate = Number(process.env.TMS_E2E_COLD_CPU_THROTTLE ?? '1');
  return Number.isFinite(rate) && rate >= 1 ? rate : 1;
}

export function profiling(): boolean {
  return process.env.TMS_E2E_COLD_PROFILE === '1';
}

/**
 * Attach to `page` before it navigates. `finish(observed)` returns the phases once the row is
 * seen. Nothing here waits on the page or changes what it does; the throttle, when asked for, is
 * the one exception and is named in every line printed.
 */
export async function watchColdLoad(
  page: Page,
  cdp: CDPSession,
): Promise<{ finish: (observed: number) => Promise<Phases> }> {
  await page.addInitScript(installMarks);
  const ports = emulatorPorts();
  const tracked = new Map<string, Tracked>();
  let zero: number | null = null;
  const ms = (timestamp: number) => Math.round((timestamp - (zero ?? timestamp)) * 1000);

  cdp.on('Network.requestWillBeSent', (event) => {
    if (zero === null && event.type === 'Document') zero = event.timestamp;
    let url: URL;
    try {
      url = new URL(event.request.url);
    } catch {
      return;
    }
    const service =
      url.port === ports.firestore ? 'firestore' : url.port === ports.auth ? 'auth' : null;
    if (service === null || zero === null) return;
    let body = event.request.postData ?? '';
    try {
      body = decodeURIComponent(body.replace(/\+/g, ' '));
    } catch {
      // Left encoded; `addTarget` is ASCII either way.
    }
    tracked.set(event.requestId, {
      request: {
        service,
        label: labelOf(url, service),
        method: event.request.method,
        start: ms(event.timestamp),
        headers: null,
        firstByte: null,
        byte90: null,
        lastByte: null,
        bytes: 0,
        addTarget: body.includes('addTarget'),
        keysTarget: body.includes('addTarget') && /"collectionId"\s*:\s*"keys"/.test(body),
        keysTargets: (body.match(/"collectionId"\s*:\s*"keys"/g) ?? []).length,
      },
      chunks: [],
    });
  });
  cdp.on('Network.responseReceived', (event) => {
    const entry = tracked.get(event.requestId);
    if (entry !== undefined) entry.request.headers = ms(event.timestamp);
  });
  cdp.on('Network.dataReceived', (event) => {
    const entry = tracked.get(event.requestId);
    if (entry === undefined) return;
    entry.chunks.push({ at: ms(event.timestamp), bytes: event.dataLength });
  });
  cdp.on('Network.loadingFinished', (event) => {
    const entry = tracked.get(event.requestId);
    if (entry !== undefined && entry.chunks.length === 0) {
      entry.request.lastByte = ms(event.timestamp);
    }
  });

  await cdp.send('Network.enable');
  await cdp.send('Performance.enable', { timeDomain: 'timeTicks' });
  const rate = cpuThrottleRate();
  if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  const profile = profiling();
  if (profile) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
  }

  const finish = async (observed: number): Promise<Phases> => {
    const inPage = await page.evaluate(readMarks);
    const metrics: Record<string, number> = {};
    for (const metric of (await cdp.send('Performance.getMetrics')).metrics) {
      if (
        ['ScriptDuration', 'TaskDuration', 'LayoutDuration', 'RecalcStyleDuration'].includes(
          metric.name,
        )
      ) {
        metrics[metric.name] = Math.round(metric.value * 1000);
      }
    }
    const requests = [...tracked.values()].map(({ request, chunks }) => {
      const total = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
      let seen = 0;
      let byte90: number | null = null;
      for (const chunk of chunks) {
        seen += chunk.bytes;
        if (byte90 === null && seen >= total * 0.9) byte90 = chunk.at;
      }
      return {
        ...request,
        bytes: total,
        firstByte: chunks[0]?.at ?? null,
        byte90,
        lastByte: chunks.at(-1)?.at ?? request.lastByte,
      };
    });
    let cpu: CpuWindow[] = [];
    if (profile) {
      const { profile: data } = (await cdp.send('Profiler.stop')) as { profile: CpuProfile };
      cpu = cpuWindows(data, zero ?? 0, inPage, requests);
      // For a deeper look than the windows give: the raw profile, loadable in DevTools.
      const dir = process.env.TMS_E2E_COLD_PROFILE_DIR ?? '';
      if (dir !== '') {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, `cold-load-${String(Date.now())}.cpuprofile`),
          JSON.stringify({ ...data, tmsZeroSeconds: zero, tmsMarks: inPage }),
        );
      }
    }
    return { ...inPage, observed, requests, metrics, cpu };
  };
  return { finish };
}

/** The Listen stream's answer: the request that carried the most bytes from Firestore. */
export function listenAnswer(phases: Phases): EmulatorRequest | undefined {
  return phases.requests
    .filter((request) => request.service === 'firestore')
    .sort((a, b) => b.bytes - a.bytes)[0];
}

/** When the keys query was asked: the first Listen POST whose `addTarget` is the keys collection. */
export function listenAsked(phases: Phases): EmulatorRequest | undefined {
  return phases.requests.find((request) => request.keysTarget);
}

/** Main-thread busy time and its top frames, per window between the stamps. */
function cpuWindows(
  profile: CpuProfile,
  zeroSeconds: number,
  marks: InPage,
  requests: EmulatorRequest[],
): CpuWindow[] {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parents.set(child, node.id);
  }
  const label = (id: number) => {
    const frame = nodes.get(id);
    const name = frame?.functionName === '' ? '(anonymous)' : (frame?.functionName ?? '?');
    const file = (frame?.url ?? '').split('/').pop() ?? '';
    return file === ''
      ? name
      : `${name}@${file.replace(/-[\w-]{8}\.js$/, '.js')}:${String(frame?.lineNumber ?? 0)}`;
  };
  const samples: { at: number; frame: string; stack: Set<string>; idle: boolean }[] = [];
  let clock = profile.startTime;
  profile.samples.forEach((id, index) => {
    clock += profile.timeDeltas[index] ?? 0;
    const stack = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parents.get(at)) {
      stack.add(label(at));
    }
    samples.push({
      at: (clock / 1e6 - zeroSeconds) * 1000,
      frame: label(id),
      stack,
      idle: nodes.get(id)?.functionName === '(idle)',
    });
  });
  const answer = requests
    .filter((r) => r.service === 'firestore')
    .sort((a, b) => b.bytes - a.bytes)[0];
  const asked = requests.find((r) => r.keysTarget);
  const stamps: [string, number | null][] = [
    ['to DOMContentLoaded', marks.domContentLoaded],
    ['to first mount', marks.appMounted],
    ['to keys asked', asked?.start ?? null],
    ['to keys answered (90%)', answer?.byte90 ?? null],
    ['to Keys <count>', marks.countShown],
    ['to first row', marks.rowShown],
  ];
  const windows: CpuWindow[] = [];
  let from = 0;
  for (const [name, to] of stamps) {
    if (to === null || to < from) continue;
    const inside = samples.filter((s) => s.at >= from && s.at < to);
    const weight = inside.length === 0 ? 0 : (to - from) / inside.length;
    const tally = new Map<string, number>();
    const inclusive = new Map<string, number>();
    let busy = 0;
    for (const sample of inside) {
      if (sample.idle) continue;
      busy += weight;
      tally.set(sample.frame, (tally.get(sample.frame) ?? 0) + weight);
      for (const frame of sample.stack) {
        inclusive.set(frame, (inclusive.get(frame) ?? 0) + weight);
      }
    }
    const ranked = (map: Map<string, number>, count: number) =>
      [...map.entries()]
        .filter(([frame]) => frame !== '(root)')
        .sort((a, b) => b[1] - a[1])
        .slice(0, count)
        .map(([frame, time]) => `${frame} ${String(Math.round(time))}`);
    windows.push({
      name,
      from: Math.round(from),
      to: Math.round(to),
      busy: Math.round(busy),
      top: ranked(tally, 6),
      inclusive: ranked(inclusive, 25),
    });
    from = to;
  }
  return windows;
}

const r = (value: number | null) => (value === null ? '-' : String(Math.round(value)));

/** One run, as lines for the spec's output. */
export function describePhases(run: number, phases: Phases): string[] {
  const asked = listenAsked(phases);
  const answer = listenAnswer(phases);
  const lookup = phases.requests.find((request) => request.label === 'accounts:lookup');
  const longTotal = phases.longTasks.reduce((sum, task) => sum + task.duration, 0);
  const lines = [
    `  run ${String(run + 1)}: observed ${String(phases.observed)} | ttfb ${r(phases.ttfb)} ` +
      `scripts ${r(phases.lastScript)} DCL ${r(phases.domContentLoaded)} mount ${r(phases.appMounted)} ` +
      `heading ${r(phases.headingShown)} fallback ${r(phases.pageFallback)} skeleton ${r(phases.keysSkeleton)} | auth lookup ${r(lookup?.start ?? null)}->${r(lookup?.lastByte ?? null)} | ` +
      `keys asked ${r(asked?.start ?? null)}, answer headers ${r(answer?.headers ?? null)} ` +
      `first byte ${r(answer?.firstByte ?? null)} 90% ${r(answer?.byte90 ?? null)} last ${r(answer?.lastByte ?? null)} ` +
      `(${String(Math.round((answer?.bytes ?? 0) / 1024))} KiB) | Keys <count> ${r(phases.countShown)} ` +
      `row ${r(phases.rowShown)} frame ${r(phases.framed)}`,
    `         main thread: script ${r(phases.metrics.ScriptDuration ?? null)} task ` +
      `${r(phases.metrics.TaskDuration ?? null)} layout ${r(phases.metrics.LayoutDuration ?? null)} ` +
      `style ${r(phases.metrics.RecalcStyleDuration ?? null)} | long tasks ${String(phases.longTasks.length)} ` +
      `= ${String(longTotal)} ms: ${phases.longTasks
        .map((task) => `${String(task.start)}+${String(task.duration)}`)
        .join(' ')}`,
    `         emulator requests: ${phases.requests
      .map(
        (request) =>
          `${request.service === 'auth' ? 'auth ' : ''}${request.label}${request.keysTarget ? `(addTarget keys x${String(request.keysTargets)})` : request.addTarget ? '(addTarget)' : ''} ` +
          `${r(request.start)}->${r(request.lastByte)} ${String(Math.round(request.bytes / 1024))}K`,
      )
      .join('; ')}`,
  ];
  for (const window of phases.cpu) {
    lines.push(
      `         cpu ${window.name} [${String(window.from)}-${String(window.to)}]: busy ` +
        `${String(window.busy)} ms; self: ${window.top.join(', ')}`,
    );
    lines.push(`           inclusive: ${window.inclusive.join(', ')}`);
  }
  return lines;
}

/**
 * The phases that ADD UP to the observed number, from the medians of the runs:
 *   boot     navigation to the app's first mount (HTML, scripts, parse, evaluate)
 *   asked    first mount to the keys query leaving the browser (auth restore, project read, ...)
 *   server   the query leaving to 90% of its answer arriving (the emulator, plus the wire)
 *   client   90% of the answer to "Keys <count>" (SDK decode, local cache, records, sort, render)
 *   row      "Keys <count>" to the first row, and the observer's own lag to `observed`
 */
export function phaseSummary(all: readonly Phases[]): Record<string, number> {
  const med = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length === 0 ? -1 : (sorted[Math.floor(sorted.length / 2)] as number);
  };
  const pick = (fn: (phases: Phases) => number | null | undefined) =>
    med(
      all
        .map(fn)
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .map((value) => Math.round(value)),
    );
  return {
    boot: pick((p) => p.appMounted),
    asked: pick((p) => (listenAsked(p)?.start ?? NaN) - (p.appMounted ?? NaN)),
    server: pick((p) => (listenAnswer(p)?.byte90 ?? NaN) - (listenAsked(p)?.start ?? NaN)),
    client: pick((p) => (p.countShown ?? NaN) - (listenAnswer(p)?.byte90 ?? NaN)),
    row: pick((p) => Math.max(p.countShown ?? 0, p.rowShown ?? 0) - (p.countShown ?? NaN)),
    frame: pick((p) => p.framed),
    observerLag: pick((p) => p.observed - (p.framed ?? NaN)),
    observed: pick((p) => p.observed),
  };
}

/**
 * The machine a run was measured on. GitHub's runners are not one machine: on this branch the same
 * suite took 434 s on one runner and 295 s on the next, every project slower or faster together, so
 * a cold-load number is only comparable to another taken on the same kind of machine.
 */
export function machineLine(): string {
  const all = cpus();
  return (
    `cold load machine: ${String(all.length)} x ${all[0]?.model.trim() ?? 'unknown cpu'}; ` +
    `load average ${loadavg()
      .map((value) => value.toFixed(2))
      .join(' ')}`
  );
}

/**
 * The paired control on the clock itself: `observed` (Node, from `page.goto`) against `framed`
 * (the page, the frame after both were in the DOM). The old clock read 89-479 ms after the page
 * on CI (run 42600192006), because it stopped on an assertion's 500 ms retry step; a clock that
 * stops on the page reads within a few frames of it. Returns the largest gap of the runs, and
 * `null` when a run has no `framed` stamp (the stamp is then what failed, not the page).
 */
export function largestClockGap(all: readonly Phases[]): number | null {
  let largest = 0;
  for (const phases of all) {
    if (phases.framed === null) return null;
    largest = Math.max(largest, phases.observed - phases.framed);
  }
  return Math.round(largest);
}

/** The largest gap {@link largestClockGap} allows: under the old clock's 500 ms retry step by far. */
export const CLOCK_GAP_MS = 100;
