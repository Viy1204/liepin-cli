import { loginCommand } from '../toolset/login.js';
import { searchCommand } from '../toolset/search.js';
import { chatlistCommand } from '../toolset/chatlist.js';
import { chatmsgCommand } from '../toolset/chatmsg.js';
import { recommendCommand } from '../toolset/recommend.js';
import { talentCommand } from '../toolset/talent.js';
import { resumeCommand } from '../toolset/resume.js';
import { greetCommand } from '../toolset/greet.js';
import { requestPhoneCommand, requestResumeCommand } from '../toolset/request.js';
import { joblistCommand } from '../toolset/joblist.js';
import { skillCommand } from '../toolset/skill.js';
import { quitCommand } from '../toolset/quit.js';
import { riskCommand } from '../toolset/risk.js';

interface Command {
  name: string;
  description: string;
  args: Array<{
    name: string;
    type: string;
    required?: boolean;
    positional?: boolean;
    default?: any;
    help: string;
  }>;
  columns: Array<{
    header: string;
    key: string;
    width: number;
    noTruncate?: boolean;
  }>;
  requiresPage?: boolean;
  func: (page: any, options: any) => Promise<any>;
}

export const commands: Command[] = [
  loginCommand,
  searchCommand,
  chatlistCommand,
  chatmsgCommand,
  recommendCommand,
  talentCommand,
  resumeCommand,
  greetCommand,
  requestPhoneCommand,
  requestResumeCommand,
  joblistCommand,
  skillCommand,
  quitCommand,
  riskCommand,
];
