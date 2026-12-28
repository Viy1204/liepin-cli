import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';

function resolveChromePath(): string {
  if (process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '';
  }

  const programFiles = process.env['PROGRAMFILES'] || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local');

  const candidates = process.platform === 'win32'
    ? [
        join(programFiles, 'Google\\Chrome\\Application\\chrome.exe'),
        join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
        join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
        join(programFiles, 'Microsoft\\Edge\\Application\\msedge.exe'),
        join(programFilesX86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ];

  return candidates.find(path => existsSync(path)) || '';
}

export const DEFAULT_CONFIG = {
  chromePath: resolveChromePath(),
  userDataDir: process.env.LIEPIN_USER_DATA_DIR || join(homedir(), '.liepin-cli', 'user-data'),
  screenshotDir: process.env.LIEPIN_SCREENSHOT_DIR || join(homedir(), '.liepin-cli', 'screenshots'),
  configDir: process.env.LIEPIN_CONFIG_DIR || join(homedir(), '.liepin-cli'),
  viewport: {
    width: 1280,
    height: 800,
  },
  proxy: process.env.LIEPIN_PROXY || '',
  debug: process.env.LIEPIN_DEBUG === 'true',
};

function loadConfigFile(): Record<string, any> {
  const configPath = join(DEFAULT_CONFIG.configDir, 'config.json');
  try {
    const data = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid config');
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('无法读取或解析 config.json，请检查配置文件及权限。');
  }
}

let cachedConfig: typeof DEFAULT_CONFIG | undefined;

export function getConfig() {
  return cachedConfig ??= { ...DEFAULT_CONFIG, ...loadConfigFile() };
}
