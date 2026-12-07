export type HlcState = {
  wallMs: number;
  counter: number;
  nodeId: string;
};

const MAX_WALL_MS = 999_999_999_999_999;
const MAX_COUNTER = 99_999;
const NODE_ID_PATTERN = /^[0-9a-f]{32}$/;
const HLC_PATTERN = /^(\d{15})-(\d{5})-([0-9a-f]{32})$/;

function assertWallMs(wallMs: number, label: string): void {
  if (!Number.isSafeInteger(wallMs) || wallMs < 0 || wallMs > MAX_WALL_MS) {
    throw new RangeError(`${label} must be an integer between 0 and ${MAX_WALL_MS}`);
  }
}

function assertCounter(counter: number): void {
  if (!Number.isInteger(counter) || counter < 0 || counter > MAX_COUNTER) {
    throw new RangeError(`counter must be an integer between 0 and ${MAX_COUNTER}`);
  }
}

function assertNodeId(nodeId: string): void {
  if (!NODE_ID_PATTERN.test(nodeId)) {
    throw new TypeError('nodeId must be 32 lowercase hexadecimal characters');
  }
}

function assertState(s: HlcState): void {
  assertWallMs(s.wallMs, 'wallMs');
  assertCounter(s.counter);
  assertNodeId(s.nodeId);
}

export function formatHlc(s: HlcState): string {
  assertState(s);
  // Fixed 15-5-32 widths allow lexicographical comparison and SQL left(hlc, 15)::bigint.
  const wall = String(s.wallMs).padStart(15, '0');
  const counter = String(s.counter).padStart(5, '0');
  return `${wall}-${counter}-${s.nodeId}`;
}

export function parseHlc(hlc: string): HlcState {
  const match = HLC_PATTERN.exec(hlc);
  if (!match) {
    throw new Error(`Malformed HLC string: ${hlc}`);
  }
  return {
    wallMs: Number(match[1]),
    counter: Number(match[2]),
    nodeId: match[3],
  };
}

export function tick(s: HlcState, nowMs: number): HlcState {
  assertState(s);
  assertWallMs(nowMs, 'nowMs');

  const wallMs = Math.max(s.wallMs, nowMs);
  const counter = wallMs === s.wallMs ? s.counter + 1 : 0;
  assertCounter(counter);

  return { wallMs, counter, nodeId: s.nodeId };
}

export function receive(s: HlcState, remote: string, nowMs: number): HlcState {
  assertState(s);
  assertWallMs(nowMs, 'nowMs');
  const remoteState = parseHlc(remote);

  const wallMs = Math.max(s.wallMs, remoteState.wallMs, nowMs);
  let counter: number;

  if (wallMs === s.wallMs && wallMs === remoteState.wallMs) {
    counter = Math.max(s.counter, remoteState.counter) + 1;
  } else if (wallMs === s.wallMs) {
    counter = s.counter + 1;
  } else if (wallMs === remoteState.wallMs) {
    counter = remoteState.counter + 1;
  } else {
    counter = 0;
  }

  assertCounter(counter);

  return { wallMs, counter, nodeId: s.nodeId };
}
