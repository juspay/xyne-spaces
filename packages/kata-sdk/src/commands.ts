import { MAX_OUTPUT_BYTES, SMALL_ANSWER_BYTES } from "./answers.js";
import type { Session } from "./session.js";
import type { ExecResult, JobStatus } from "./types.js";

interface ExecuteResponse {
  stdout?: unknown;
  stderr?: unknown;
  exit_code?: unknown;
}

interface DetachedResponse {
  jobId?: unknown;
}

interface JobResponse {
  done?: unknown;
  stdout?: unknown;
  stderr?: unknown;
  exitCode?: unknown;
}

export class CommandsModule {
  constructor(private readonly session: Session) {}

  async run(cmd: string, timeoutMs = 60_000, maxBytes = MAX_OUTPUT_BYTES): Promise<ExecResult> {
    if (cmd.trim().length === 0) {
      throw new Error("Command must be a non-empty string.");
    }

    const response = await this.session.requestJson<ExecuteResponse>("/execute", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command: cmd, timeoutMs }),
      signal: AbortSignal.timeout(timeoutMs),
    }, maxBytes);

    return {
      stdout: typeof response.stdout === "string" ? response.stdout : "",
      stderr: typeof response.stderr === "string" ? response.stderr : "",
      exitCode: typeof response.exit_code === "number" ? response.exit_code : 1,
    };
  }

  /** Post a call sealed to the sandbox router (its /sealed/tool); returns its sealed answer. */
  async runSealed(call: string, timeoutMs = 60_000): Promise<string> {
    const { answer } = await this.session.requestJson<{ answer?: unknown }>("/sealed/tool", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ call }),
      // The router ends the call at its timeout and says so: wait a little longer than that.
      signal: AbortSignal.timeout(timeoutMs + 15_000),
    });
    if (typeof answer !== "string") throw new Error("Invalid response from the sandbox router: missing answer.");
    return answer;
  }

  /** Post a call for a file, sealed to the sandbox router (its /sealed/file); returns its sealed records as they come. */
  async streamSealed(call: string, timeoutMs: number): Promise<ReadableStream<Uint8Array>> {
    const response = await this.session.request("/sealed/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ call }),
      signal: AbortSignal.timeout(timeoutMs + 15_000),
    });
    if (!response.body) throw new Error("Invalid response from the sandbox router: missing file.");
    return response.body;
  }

  async runDetached(cmd: string): Promise<string> {
    if (cmd.trim().length === 0) {
      throw new Error("Command must be a non-empty string.");
    }

    const response = await this.session.requestJson<DetachedResponse>("/execute/detached", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: cmd }),
    }, SMALL_ANSWER_BYTES);

    if (typeof response.jobId !== "string") {
      throw new Error("Invalid response from detached execute: missing jobId.");
    }

    return response.jobId;
  }

  /** A job's state and output; within `timeoutMs`, else as any call. */
  async pollJob(jobId: string, timeoutMs?: number): Promise<JobStatus> {
    const response = await this.session.requestJson<JobResponse>(`/jobs/${jobId}`, {
      method: "GET",
      ...(timeoutMs !== undefined && { signal: AbortSignal.timeout(timeoutMs) }),
    }, MAX_OUTPUT_BYTES);

    return {
      done: response.done === true,
      stdout: typeof response.stdout === "string" ? response.stdout : "",
      stderr: typeof response.stderr === "string" ? response.stderr : "",
      exitCode: typeof response.exitCode === "number" ? response.exitCode : null,
    };
  }
}
