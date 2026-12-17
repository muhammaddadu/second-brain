import type { PlatformId, ResolvedDownload } from './downloads';

type Browser = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> & {
  userAgentData?: {
    mobile: boolean;
    platform: string;
    getHighEntropyValues?: (keys: string[]) => Promise<{ architecture?: string; bitness?: string }>;
  };
};

// A known OS can still need a choice between two builds.
export type Device = PlatformId | 'choose-mac' | 'choose-linux';

export async function detectDevice(browser: Browser): Promise<Device | null> {
  const { userAgent, platform, maxTouchPoints, userAgentData: hints } = browser;
  const os = hints?.platform || platform;
  if (hints?.mobile || /Android|CrOS|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(userAgent)) {
    return null;
  }
  const mac = /^Mac/i.test(os);
  const linux = /^Linux/i.test(os);
  const windows = /^Win/i.test(os);
  if ((!mac && !linux && !windows) || (mac && maxTouchPoints > 1)) return null;

  const cpu = await hints?.getHighEntropyValues?.(['architecture', 'bitness']).catch(() => null);
  if (cpu?.bitness === '32') return null;
  if (windows) {
    // Win32 is also reported on 64-bit Windows. The same installer serves x64 and Arm.
    return cpu?.bitness === '64' || /Win64|WOW64|x64|ARM64/i.test(userAgent) ? 'windows' : null;
  }

  if (cpu?.bitness === '64' && cpu.architecture) {
    if (cpu.architecture === 'arm') return mac ? 'mac-arm64' : 'linux-arm64';
    if (cpu.architecture === 'x86') return mac ? 'mac-x64' : 'linux';
    return null;
  }
  // MacIntel is common on Apple silicon. Reduced Chromium strings can also mask Linux ARM.
  if (mac) return 'choose-mac';
  if (!hints && !/Chrom(e|ium)\//i.test(userAgent)) {
    if (/aarch64|arm64/i.test(platform)) return 'linux-arm64';
    if (/x86_64|amd64/i.test(platform)) return 'linux';
    if (/i[3-6]86|armv[67]/i.test(platform)) return null;
  }
  return 'choose-linux';
}

export function suggestDownload(device: Device | null, downloads: ResolvedDownload[]) {
  if (device === 'choose-mac' || device === 'choose-linux') {
    const mac = device === 'choose-mac';
    const choices = downloads.filter(({ id }) => id.startsWith(mac ? 'mac-' : 'linux'));
    return choices.length ? { label: mac ? 'Mac' : 'Linux', choices } : null;
  }
  const match = downloads.find(({ id }) => id === device);
  return match ? { label: match.label === 'macOS' ? 'Mac' : match.label, match } : null;
}
