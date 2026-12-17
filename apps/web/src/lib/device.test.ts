import { describe, expect, it } from 'vitest';
import { detectDevice, suggestDownload } from './device';
import { DOWNLOAD_OPTIONS } from './downloads';

const mac = { platform: 'MacIntel', userAgent: 'Macintosh; Intel Mac OS X', maxTouchPoints: 0 };
const linux = { platform: 'Linux x86_64', userAgent: 'X11; Linux x86_64', maxTouchPoints: 0 };

describe('detectDevice', () => {
  it.each([
    ['macOS', 'arm', 'mac-arm64'],
    ['macOS', 'x86', 'mac-x64'],
    ['Linux', 'arm', 'linux-arm64'],
    ['Linux', 'x86', 'linux'],
    ['Windows', 'arm', 'windows'],
    ['Windows', 'x86', 'windows'],
    ['Linux', 'riscv', null],
  ] as const)('uses browser hints for %s on %s', async (platform, architecture, expected) => {
    const userAgentData = {
      platform,
      mobile: false,
      getHighEntropyValues: async () => ({ architecture, bitness: '64' }),
    };
    expect(await detectDevice({ ...linux, userAgentData })).toBe(expected);
  });

  it('asks for the chip if hints are missing or blocked', async () => {
    expect(await detectDevice(mac)).toBe('choose-mac');
    const partial = {
      platform: 'macOS',
      mobile: false,
      getHighEntropyValues: async () => ({ bitness: '64' }),
    };
    expect(await detectDevice({ ...mac, userAgentData: partial })).toBe('choose-mac');
    const blocked = {
      platform: 'Linux',
      mobile: false,
      getHighEntropyValues: async () => {
        throw new Error('denied');
      },
    };
    expect(await detectDevice({ ...linux, userAgentData: blocked })).toBe('choose-linux');
    expect(await detectDevice({ ...linux, userAgent: 'Chrome/136.0.0.0' })).toBe('choose-linux');
  });

  it('recognises explicit desktop platforms without client hints', async () => {
    expect(await detectDevice(linux)).toBe('linux');
    expect(await detectDevice({ ...linux, platform: 'Linux aarch64' })).toBe('linux-arm64');
    expect(
      await detectDevice({ ...mac, platform: 'Win32', userAgent: 'Windows NT 10.0; Win64; x64' }),
    ).toBe('windows');
  });

  it.each([
    { ...mac, maxTouchPoints: 5 },
    { ...linux, userAgent: 'Linux; Android 16' },
    { ...linux, userAgent: 'X11; CrOS x86_64' },
    { ...linux, userAgentData: { platform: 'Linux', mobile: true } },
    { ...linux, platform: 'Linux i686' },
    { ...mac, platform: 'Win32', userAgent: 'Windows NT 6.1' },
    { ...linux, platform: 'FreeBSD' },
    {
      ...linux,
      userAgentData: {
        platform: 'Linux',
        mobile: false,
        getHighEntropyValues: async () => ({ bitness: '32' }),
      },
    },
  ])('leaves unsupported devices to the full list (%#)', async (browser) => {
    expect(await detectDevice(browser)).toBeNull();
  });
});

describe('suggestDownload', () => {
  const all = DOWNLOAD_OPTIONS.map((option) => ({
    ...option,
    fileName: option.id,
    url: `/${option.id}`,
  }));
  it('links only to the exact build when available', () => {
    expect(suggestDownload('mac-arm64', all)?.match?.url).toBe('/mac-arm64');
    expect(
      suggestDownload(
        'mac-arm64',
        all.filter((item) => item.id !== 'mac-arm64'),
      ),
    ).toBeNull();
    expect(suggestDownload(null, all)).toBeNull();
    expect(suggestDownload('choose-linux', [])).toBeNull();
  });
  it('limits the processor choice to the detected OS without assuming the only build fits', () => {
    expect(suggestDownload('choose-mac', all)?.choices?.map((item) => item.id)).toEqual([
      'mac-arm64',
      'mac-x64',
    ]);
    const partial = suggestDownload(
      'choose-linux',
      all.filter((item) => item.id !== 'linux'),
    );
    expect(partial?.choices?.map((item) => item.id)).toEqual(['linux-arm64']);
    expect(partial?.match).toBeUndefined();
  });
});
