import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

export interface Account {
  username: string;
  password: string;
}

export type Runtime = 'docker' | 'dind' | 'kubernetes';

export interface Site {
  name: string;
  // where the client runs: docker of this machine, its own DinD container, or a DinD pod in kind
  runtime: Runtime;
  // account of the site on the platform
  platformAccount: string;
  url: string;
  admin: Account;
}

export interface Stack {
  platform: {
    host: string;
    url: string;
    // TCP port of the relay, published on this machine
    relayPort: number;
    // test CA that signed the platform certificate
    caFile: string;
    admin: Account;
  };
  sites: Site[];
}

const STACK_FILE = join(__dirname, '..', '..', '.stack', 'stack.json');

function readStack(): Stack {
  if (!existsSync(STACK_FILE)) {
    throw new Error(`${STACK_FILE} is missing: start the network first with 'npm run stack:up'`);
  }
  return JSON.parse(readFileSync(STACK_FILE, 'utf8')) as Stack;
}

// written by stack/up.sh
export const stack = readStack();
