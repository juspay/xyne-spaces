// Fixtures for injection.yml, run by `semgrep --test .semgrep/owasp`.
import { Prisma } from '@prisma/client';
import { exec, execFile } from 'node:child_process';

async function sql(prisma: any, id: string, table: string) {
  // ruleid: owasp-a03-prisma-raw-unsafe
  await prisma.$queryRawUnsafe(`SELECT * FROM users WHERE id = '${id}'`.trim());
  // ruleid: owasp-a03-prisma-raw-unsafe
  await prisma.$executeRawUnsafe('DELETE FROM t WHERE id = ' + id);
  // ok: owasp-a03-prisma-raw-unsafe
  await prisma.$queryRawUnsafe('SELECT 1');
  // ok: owasp-a03-prisma-raw-unsafe
  await prisma.$queryRaw`SELECT * FROM users WHERE id = ${id}`;

  // ruleid: owasp-a03-prisma-raw-fragment
  Prisma.sql`SELECT * FROM ${Prisma.raw(table)}`;
  // ok: owasp-a03-prisma-raw-fragment
  Prisma.sql`SELECT * FROM ${Prisma.raw('users')}`;
}

function code(input: string) {
  // ruleid: owasp-a03-eval
  eval(input);
  // ruleid: owasp-a03-eval
  new Function('a', input);
  // ok: owasp-a03-eval
  JSON.parse(input);
}

function shell(branch: string) {
  // ruleid: owasp-a03-shell-command-string
  exec(`git checkout ${branch}`);
  // ruleid: owasp-a03-shell-command-string
  exec('git checkout ' + branch);
  // ok: owasp-a03-shell-command-string
  exec('git status');
  // ok: owasp-a03-shell-command-string
  execFile('git', ['checkout', branch]);
}
