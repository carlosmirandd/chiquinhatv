import { describe, expect, it } from 'vitest';
import {
  buildExportFile,
  canCompress,
  decodeShare,
  encodeShare,
  fromBase64Url,
  fromWire,
  MAX_SHARE_URL,
  parseExportFile,
  readShareHash,
  ShareError,
  shareLink,
  sharedToUserChannel,
  toBase64Url,
  toShared,
  toWire,
} from './share';
import type { UserChannel } from './userChannels';

/** Right-to-left override: a classic trick to spoof names. */
const RLO = String.fromCodePoint(0x202e);

const NOW = Date.parse('2026-12-03T15:00:00-03:00');
const LIST = 'PL1234567890abcdef';
const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'];

function channel(over: Partial<UserChannel> = {}): UserChannel {
  return {
    id: 'u-test1234',
    number: 901,
    name: 'Dinos da Ana',
    description: 'Só dinossauros',
    emoji: '🦕',
    color: '#d2f4e1',
    lang: 'pt',
    timezone: 'America/Sao_Paulo',
    mode: 'periods',
    sources: [
      { type: 'playlist', id: LIST, title: 'Playlist title (YouTube data)', fetchedAt: NOW },
      { type: 'video', id: ids[2]! },
    ],
    videos: [
      { id: ids[0]!, src: `p:${LIST}`, title: 'Secret title', author: 'Author', fetchedAt: NOW, duration: 321, durationAt: NOW },
      { id: ids[1]!, src: `p:${LIST}`, duration: 123, durationAt: NOW },
      { id: ids[2]!, src: `v:${ids[2]}` },
    ],
    programs: [
      { slot: 'all', title: 'Tudo', sources: [] },
      { slot: 'night', title: '', sources: [] },
      { slot: 'morning', title: 'Manhã', sources: [`p:${LIST}`] },
      { slot: 'afternoon', title: '', sources: [`p:${LIST}`, `v:${ids[2]}`] },
      { slot: 'evening', title: '', sources: [] },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

describe('share payload', () => {
  it('carries only ids and what the viewer typed', () => {
    const wire = toWire(toShared(channel()));
    const json = JSON.stringify(wire);
    expect(json).not.toContain('Secret title');
    expect(json).not.toContain('Author');
    expect(json).not.toContain('Playlist title');
    expect(json).not.toContain('321');
    expect(json).not.toContain('America/Sao_Paulo');
    expect(wire).toEqual({
      i: 'u-test1234',
      n: 'Dinos da Ana',
      d: 'Só dinossauros',
      e: '🦕',
      c: '#d2f4e1',
      l: 'pt',
      m: 'p',
      s: [`p:${LIST}`, `v:${ids[2]}`],
      v: [
        [ids[0], 0],
        [ids[1], 0],
        [ids[2], 1],
      ],
      p: [
        { k: 'all', t: 'Tudo' },
        { k: 'morning', t: 'Manhã', s: [0] },
        { k: 'afternoon', s: [0, 1] },
      ],
    });
  });

  it('drops period assignments of loop channels', () => {
    const wire = toWire(toShared(channel({ mode: 'loop' })));
    expect(wire.p).toEqual([
      { k: 'all', t: 'Tudo' },
      { k: 'morning', t: 'Manhã' },
    ]);
  });

  it('round-trips through the wire format', () => {
    const shared = toShared(channel());
    expect(fromWire(JSON.parse(JSON.stringify(toWire(shared))))).toEqual(shared);
  });

  it('gives received loop channels every source in every period, like a channel built here', async () => {
    // What the wizard stores for a loop channel: every pasted source ticked in every period.
    const all = [`p:${LIST}`, `v:${ids[2]}`];
    const sender = channel({
      mode: 'loop',
      programs: [
        { slot: 'all', title: 'Tudo', sources: [] },
        { slot: 'night', title: '', sources: all },
        { slot: 'morning', title: 'Manhã', sources: all },
        { slot: 'afternoon', title: '', sources: all },
        { slot: 'evening', title: '', sources: all },
      ],
    });
    const shared = await decodeShare(await encodeShare(sender));
    const received = sharedToUserChannel(shared, { id: 'u-new00000', number: 905, timezone: 'Europe/Lisbon', now: NOW });
    expect(received.mode).toBe('loop');
    expect(received.programs).toEqual(sender.programs);
    // The typed period names still travel; only the ticks are rebuilt.
    expect(fromWire(toWire(toShared(channel({ mode: 'loop' })))).programs).toEqual([
      { slot: 'all', title: 'Tudo', sources: [] },
      { slot: 'night', title: '', sources: all },
      { slot: 'morning', title: 'Manhã', sources: all },
      { slot: 'afternoon', title: '', sources: all },
      { slot: 'evening', title: '', sources: all },
    ]);
  });

  it('keeps period ticks a loop payload does carry', () => {
    const out = fromWire({
      n: 'X',
      m: 'l',
      s: [`v:${ids[0]}`, `v:${ids[1]}`],
      v: [
        [ids[0], 0],
        [ids[1], 1],
      ],
      p: [{ k: 'night', s: [1] }],
    });
    expect(out.programs.map((p) => p.sources)).toEqual([[], [`v:${ids[1]}`], [], [], []]);
  });
});

describe('strict validation of untrusted payloads', () => {
  const valid = () => toWire(toShared(channel())) as unknown as Record<string, unknown>;
  const expectCode = (fn: () => unknown, code: string) => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(ShareError);
      expect((err as ShareError).code).toBe(code);
      return;
    }
    throw new Error('expected a ShareError');
  };

  it('rejects malformed structures', () => {
    expectCode(() => fromWire(null), 'invalid');
    expectCode(() => fromWire([]), 'invalid');
    expectCode(() => fromWire({ ...valid(), n: '' }), 'invalid');
    expectCode(() => fromWire({ ...valid(), n: 42 }), 'invalid');
    expectCode(() => fromWire({ ...valid(), s: 'p:x' }), 'invalid');
    expectCode(() => fromWire({ ...valid(), s: ['p:<script>alert(1)</script>'] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), v: [['not-an-id', 0]] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), v: [[ids[0], 9]] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), v: [[ids[0], 0.5]] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), p: [{ k: 'brunch' }] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), p: [{ k: 'all' }, { k: 'all' }] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), p: [{ k: 'morning', s: [7] }] }), 'invalid');
    expectCode(() => fromWire({ ...valid(), v: [] }), 'empty');
  });

  it('caps counts', () => {
    const many = Array.from({ length: 301 }, (_, i) => [`${String(i).padStart(11, 'x')}`, 0]);
    expectCode(() => fromWire({ ...valid(), v: many }), 'invalid');
  });

  it('sanitizes text and falls back for unknown emoji/colors/languages', () => {
    const out = fromWire({ ...valid(), n: ` Dinos${RLO} da\n Ana `.padEnd(80, '!'), e: '<img>', c: 'javascript:1', l: 'xx', i: 'evil' });
    expect(out.name).toHaveLength(40);
    expect(out.name.startsWith('Dinos da Ana')).toBe(true);
    expect(out).toMatchObject({ emoji: '📺', color: '#cdeafe', lang: 'pt' });
    expect(out.id).toBeUndefined();
  });

  it('ignores duplicate videos and unused sources', () => {
    const out = fromWire({
      n: 'X',
      s: [`v:${ids[0]}`, `v:${ids[1]}`],
      v: [
        [ids[0], 0],
        [ids[0], 0],
      ],
      p: [{ k: 'night', s: [0, 1] }],
    });
    expect(out.videos).toEqual([{ id: ids[0], src: `v:${ids[0]}` }]);
    expect(out.sources).toEqual([{ type: 'video', id: ids[0] }]);
    expect(out.programs.find((p) => p.slot === 'night')?.sources).toEqual([`v:${ids[0]}`]);
  });
});

describe('tokens', () => {
  it('encodes base64url without padding', () => {
    const bytes = new Uint8Array([0, 250, 251, 252, 253, 254, 255]);
    const s = toBase64Url(bytes);
    expect(s).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(fromBase64Url(s)).toEqual(bytes);
    expect(() => fromBase64Url('a+b/')).toThrow(ShareError);
  });

  it('round-trips compressed (v1) and plain (v0) tokens', async () => {
    expect(canCompress()).toBe(true);
    const ch = channel();
    const v1 = await encodeShare(ch);
    const v0 = await encodeShare(ch, { compress: false });
    expect(v1.startsWith('v1.')).toBe(true);
    expect(v0.startsWith('v0.')).toBe(true);
    expect(await decodeShare(v1)).toEqual(toShared(ch));
    expect(await decodeShare(v0)).toEqual(toShared(ch));
  });

  it('keeps a 300-video channel well under the URL limit', async () => {
    const videos = Array.from({ length: 300 }, (_, i) => ({
      id: (i.toString(36) + 'Ab_-9xYz0qW').slice(0, 11),
      src: `p:${LIST}`,
    }));
    const big = channel({ mode: 'loop', sources: [{ type: 'playlist', id: LIST }], videos });
    const token = await encodeShare(big);
    expect(shareLink(token, 'https://example.github.io/chiquinhatv/').length).toBeLessThan(MAX_SHARE_URL);
  });

  it('rejects broken tokens', async () => {
    await expect(decodeShare('v9.abc')).rejects.toMatchObject({ code: 'format' });
    await expect(decodeShare('nonsense')).rejects.toMatchObject({ code: 'format' });
    await expect(decodeShare('v1.AAAA')).rejects.toBeInstanceOf(ShareError);
    await expect(decodeShare(`v0.${toBase64Url(new TextEncoder().encode('{not json'))}`)).rejects.toMatchObject({ code: 'corrupt' });
    await expect(decodeShare(`v1.${'A'.repeat(20_000)}`)).rejects.toMatchObject({ code: 'too-big' });
  });

  it('refuses decompression bombs', async () => {
    // 1 MB of spaces deflates to ~1 KB.
    const bomb = new TextEncoder().encode(`{"n":"x"${' '.repeat(1024 * 1024)}}`);
    const stream = new Blob([bomb]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    await expect(decodeShare(`v1.${toBase64Url(compressed)}`)).rejects.toMatchObject({ code: 'too-big' });
  });

  it('reads tokens from the location hash and builds links', () => {
    expect(readShareHash('#c=v1.abc_-')).toBe('v1.abc_-');
    expect(readShareHash('#c=v1.abc&x=1')).toBe('v1.abc');
    expect(readShareHash('#guide')).toBeNull();
    expect(shareLink('v1.x', 'https://a.github.io/tv/#old')).toBe('https://a.github.io/tv/#c=v1.x');
  });
});

describe('export files', () => {
  it('round-trips and holds no YouTube data', () => {
    const file = buildExportFile([channel(), channel({ id: 'u-other999', name: 'Outro' })], NOW);
    const text = JSON.stringify(file);
    expect(text).not.toContain('Secret title');
    expect(file.exportedAt).toBe(new Date(NOW).toISOString());
    const parsed = parseExportFile(text);
    expect(parsed.map((c) => c.name)).toEqual(['Dinos da Ana', 'Outro']);
  });

  it('rejects other files', () => {
    expect(() => parseExportFile('not json')).toThrow(ShareError);
    expect(() => parseExportFile('{"format":"other"}')).toThrow(ShareError);
    expect(() => parseExportFile(JSON.stringify({ format: 'chiquinhatv/channels', version: 1, channels: [] }))).toThrow(ShareError);
    expect(() => parseExportFile(JSON.stringify({ format: 'chiquinhatv/channels', version: 1, channels: [{ n: 'x' }] }))).toThrow(
      ShareError,
    );
  });
});

describe('sharedToUserChannel', () => {
  it('builds a stored channel reusing durations measured on this device', () => {
    const shared = toShared(channel());
    const ch = sharedToUserChannel(shared, {
      id: 'u-new00000',
      number: 905,
      timezone: 'Europe/Lisbon',
      now: NOW,
      durations: { [ids[1]!]: { d: 99, at: NOW } },
    });
    expect(ch).toMatchObject({ id: 'u-new00000', number: 905, timezone: 'Europe/Lisbon', mode: 'periods', name: 'Dinos da Ana' });
    expect(ch.videos).toEqual([
      { id: ids[0], src: `p:${LIST}` },
      { id: ids[1], src: `p:${LIST}`, duration: 99, durationAt: NOW },
      { id: ids[2], src: `v:${ids[2]}` },
    ]);
    expect(ch.programs.find((p) => p.slot === 'afternoon')?.sources).toEqual([`p:${LIST}`, `v:${ids[2]}`]);
  });
});
