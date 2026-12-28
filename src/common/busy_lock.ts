// 面板用 pid 判断占用提示是否有效，切换浏览器模式会中断进行中的命令。
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SOURCE = 'liepin';

function lockFile(): string {
  return join(homedir(), '.recruit-browser', `${SOURCE}.busy.json`);
}

export function acquireBusyLock(command: string): boolean {
  try {
    mkdirSync(join(homedir(), '.recruit-browser'), { recursive: true });
    writeFileSync(
      lockFile(),
      JSON.stringify({ pid: process.pid, command: `liepin ${command}`, startedAt: Date.now() }),
    );
    return true;
  } catch {
    console.error('写入浏览器占用提示失败，操作期间请勿切换浏览器模式。');
    return false;
  }
}

export function releaseBusyLock(): void {
  try {
    const file = lockFile();
    if (JSON.parse(readFileSync(file, 'utf8')).pid === process.pid) unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('清理浏览器占用提示失败。');
  }
}
