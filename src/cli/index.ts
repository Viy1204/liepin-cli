#!/usr/bin/env node
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { CdpBrowser, probeRemoteHeadless } from '../browser/cdp_browser.js';
import { commands } from './commands.js';
import { assertRiskStopAllowed, recordRiskStop } from '../common/risk-stop.js';
import { acquireBusyLock, releaseBusyLock } from '../common/busy_lock.js';

const pkg = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf-8'),
);

function showHelp(): void {
  console.log(`
猎聘 CLI - 猎聘自动化命令行工具

用法:
  liepin <command> [options]

命令:
${commands.map(cmd => `  ${cmd.name.padEnd(15)} ${cmd.description}`).join('\n')}

选项:
  --help, -h      显示帮助信息
  --version, -v   显示版本信息
  --json          以 JSON 格式输出（AI Agent 友好）

示例:
  liepin search 前端工程师
  liepin search 前端工程师 --city 北京 --experience 3-5年
  liepin resume <简历ID>          # 取 search / recommend / talent 的 resume_id
  liepin chatlist
  liepin chatmsg <对方imId> --resolve-resume --json
  liepin recommend
`);
}

function showVersion(): void {
  console.log(`liepin-cli v${pkg.version}`);
}

function parseArgs(args: string[]): { command: string; options: Record<string, any> } {
  let command = '';
  const options: Record<string, any> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--version' || arg === '-v') {
      options.version = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        options[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const value = args[i + 1];
        if (value !== undefined && !value.startsWith('--')) {
          options[key] = value;
          i++;
        } else {
          options[key] = true;
        }
      }
    } else if (!command) {
      command = arg;
    } else if (!options.positional) {
      options.positional = arg;
    }
  }

  return { command, options };
}

function formatOutput(
  data: any,
  columns: Array<{ header: string; key: string; width: number; noTruncate?: boolean }>,
  asJson: boolean = false,
): void {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (Array.isArray(data)) {
    const header = columns.map(col => col.header.padEnd(col.width)).join(' | ');
    console.log(header);
    console.log('-'.repeat(header.length));

    for (const item of data) {
      const row = columns.map(col => {
        const value = String(item[col.key] || '');
        // 下游命令直接使用完整标识符，不能按列宽截断。
        if (col.noTruncate) return value.padEnd(col.width);
        return value.length > col.width ? value.slice(0, col.width - 3) + '...' : value.padEnd(col.width);
      }).join(' | ');
      console.log(row);
    }
  } else {
    for (const [key, value] of Object.entries(data)) {
      const column = columns.find(col => col.key === key);
      const header = column?.header ?? key;
      console.log(`${header}: ${value}`);
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    showHelp();
    return;
  }

  const { command, options } = parseArgs(args);

  if (options.help) {
    showHelp();
    return;
  }

  if (options.version) {
    showVersion();
    return;
  }

  if (command === 'help') {
    showHelp();
    return;
  }

  const cmd = commands.find(c => c.name === command);
  if (!cmd) {
    console.error(`错误: 未知命令 '${command}'`);
    console.error('使用 --help 查看可用命令');
    process.exit(1);
  }

  const cmdOptions: Record<string, any> = {};
  
  if (options.positional) {
    const requiredArg = cmd.args.find(a => a.required && a.positional);
    if (requiredArg) {
      cmdOptions[requiredArg.name] = options.positional;
    }
  }

  for (const arg of cmd.args) {
    if (options[arg.name] !== undefined) {
      cmdOptions[arg.name] = options[arg.name];
    } else if (arg.default !== undefined) {
      cmdOptions[arg.name] = arg.default;
    }
  }

  const requiresPage = cmd.requiresPage !== false;

  let browser: CdpBrowser | null = null;
  let admitted = false;
  let busyLockAcquired = false;
  let page: any = null;

  try {
    if (requiresPage) {
      assertRiskStopAllowed();
      admitted = true;
    }

    for (const arg of cmd.args) {
      if (arg.required && !cmdOptions[arg.name]) {
        console.error(`错误: 缺少必需参数 '${arg.name}'`);
        console.error(`使用 liepin ${command} --help 查看帮助`);
        process.exitCode = 1;
        return;
      }
    }

    if (requiresPage) {
      // 仅在没有实例时强制有头，已有会话先由 login 验证，避免反复扫码。
      if (command === 'login' && (await probeRemoteHeadless()) === null) {
        process.env.LIEPIN_HEADLESS = 'false';
      }

      busyLockAcquired = acquireBusyLock(command);

      browser = new CdpBrowser({ allowRiskPage: command === 'login' });
      page = await browser.launch();
    }

    const result = await cmd.func(page, cmdOptions);

    formatOutput(result, cmd.columns, options.json === true);
  } catch (error) {
    console.error('错误:', error instanceof Error ? error.message : String(error));
    const name = error instanceof Error ? error.name : '';
    if (admitted && name === 'RiskControlError') {
      try {
        recordRiskStop(command);
      } catch (writeError) {
        console.error('本地停止记录保存失败，停止状态未能持久保存，请勿继续自动化:',
          writeError instanceof Error ? writeError.message : String(writeError));
      }
    }
    process.exitCode = name === 'AuthExpiredError' ? 2 : name === 'RiskControlError' ? 3 : 1;
  } finally {
    try { await browser?.disconnect(); } finally {
      if (busyLockAcquired) releaseBusyLock();
    }
  }
}

main().catch(error => {
  console.error('致命错误:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
