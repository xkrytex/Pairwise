import { describe, expect, test } from 'vitest';
import { formatHlc, parseHlc, receive, tick } from '../../src/sync/hlc';

const node = '0f3c9a2b7d104e5f8a6b1c2d3e4f5a6b';
const remoteNode = 'f'.repeat(32);

describe('hlc', () => {
  test('tick moves forward even when the wall clock goes backwards', () => {
    const a = tick({ wallMs: 1000, counter: 0, nodeId: node }, 900);
    expect(a).toEqual({ wallMs: 1000, counter: 1, nodeId: node });
  });

  test('formatted values sort in causal order', () => {
    const s1 = tick({ wallMs: 0, counter: 0, nodeId: node }, 1765100000000);
    const s2 = tick(s1, 1765100000000);
    expect(formatHlc(s1) < formatHlc(s2)).toBe(true);
  });

  test('receive jumps past a remote clock that is ahead', () => {
    const remote = formatHlc({ wallMs: 5000, counter: 3, nodeId: remoteNode });
    const r = receive({ wallMs: 1000, counter: 0, nodeId: node }, remote, 1200);
    expect(r).toEqual({ wallMs: 5000, counter: 4, nodeId: node });
  });

  test('parseHlc is the inverse of formatHlc', () => {
    const s = { wallMs: 1765100000000, counter: 42, nodeId: node };
    expect(parseHlc(formatHlc(s))).toEqual(s);
  });

  test('formatHlc produces exact 15-5-32 zero-padded format', () => {
    expect(formatHlc({ wallMs: 1765100000000, counter: 0, nodeId: node })).toBe(
      `001765100000000-00000-${node}`,
    );
  });

  test('receive increments max counter when local and remote wallMs tie ahead of nowMs', () => {
    const remote = formatHlc({ wallMs: 5000, counter: 7, nodeId: remoteNode });
    const r = receive({ wallMs: 5000, counter: 3, nodeId: node }, remote, 4000);
    expect(r).toEqual({ wallMs: 5000, counter: 8, nodeId: node });

    const rLocalHigher = receive(
      { wallMs: 5000, counter: 9, nodeId: node },
      remote,
      5000,
    );
    expect(rLocalHigher).toEqual({ wallMs: 5000, counter: 10, nodeId: node });
  });

  test('receive increments local counter when local wallMs is strictly ahead of remote and nowMs', () => {
    const remote = formatHlc({ wallMs: 4000, counter: 9, nodeId: remoteNode });
    const r = receive({ wallMs: 5000, counter: 2, nodeId: node }, remote, 4500);
    expect(r).toEqual({ wallMs: 5000, counter: 3, nodeId: node });
  });

  test('receive resets counter to 0 when nowMs is strictly ahead of local and remote', () => {
    const remote = formatHlc({ wallMs: 5000, counter: 9, nodeId: remoteNode });
    const r = receive({ wallMs: 4000, counter: 5, nodeId: node }, remote, 6000);
    expect(r).toEqual({ wallMs: 6000, counter: 0, nodeId: node });
  });

  test('tick resets counter to 0 when nowMs advances past local wallMs', () => {
    const next = tick({ wallMs: 1000, counter: 12, nodeId: node }, 2000);
    expect(next).toEqual({ wallMs: 2000, counter: 0, nodeId: node });
  });

  test('parseHlc throws on malformed HLC strings', () => {
    expect(() => parseHlc('')).toThrow();
    expect(() => parseHlc(`1765100000000-00000-${node}`)).toThrow();
    expect(() => parseHlc(`001765100000000-0000-${node}`)).toThrow();
    expect(() => parseHlc(`001765100000000-00000-${node.toUpperCase()}`)).toThrow();
    expect(() =>
      parseHlc('001765100000000-00000-0f3c9a2b-7d10-4e5f-8a6b-1c2d3e4f5a6b'),
    ).toThrow();
    expect(() => parseHlc(`001765100000000-00000-0f3c9a2b7d104e5f8a6b1c2d3e4f5a6g`)).toThrow();
  });

  test('formatHlc validates wallMs, counter, and nodeId bounds', () => {
    expect(() => formatHlc({ wallMs: -1, counter: 0, nodeId: node })).toThrow();
    expect(() => formatHlc({ wallMs: 1.5, counter: 0, nodeId: node })).toThrow();
    expect(() => formatHlc({ wallMs: 1_000_000_000_000_000, counter: 0, nodeId: node })).toThrow();
    expect(() => formatHlc({ wallMs: 1000, counter: -1, nodeId: node })).toThrow();
    expect(() => formatHlc({ wallMs: 1000, counter: 100000, nodeId: node })).toThrow();
    expect(() => formatHlc({ wallMs: 1000, counter: 0, nodeId: 'bad' })).toThrow();
  });

  test('tick and receive throw on counter overflow', () => {
    expect(() => tick({ wallMs: 1000, counter: 99999, nodeId: node }, 1000)).toThrow();
    const remote = formatHlc({ wallMs: 1000, counter: 99999, nodeId: remoteNode });
    expect(() => receive({ wallMs: 1000, counter: 0, nodeId: node }, remote, 1000)).toThrow();
  });

  test('tick and receive validate nowMs', () => {
    expect(() => tick({ wallMs: 1000, counter: 0, nodeId: node }, -1)).toThrow();
    expect(() => tick({ wallMs: 1000, counter: 0, nodeId: node }, 10.5)).toThrow();
    const remote = formatHlc({ wallMs: 1000, counter: 0, nodeId: remoteNode });
    expect(() => receive({ wallMs: 1000, counter: 0, nodeId: node }, remote, Number.NaN)).toThrow();
  });
});
