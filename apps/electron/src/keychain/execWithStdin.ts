import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/** Runs a command with `input` on its stdin, so a private key is never written to a file. */
export async function execWithStdin(file: string, args: string[], input: string | Buffer): Promise<Buffer> {
    const run = execFileAsync(file, args, { encoding: 'buffer' });
    // The command can exit before it reads its input; its own error is the one to report.
    run.child.stdin?.on('error', () => undefined);
    run.child.stdin?.end(input);
    try {
        return (await run).stdout;
    } catch (e: any) {
        e.stderr = e.stderr?.toString();
        throw e;
    }
}
