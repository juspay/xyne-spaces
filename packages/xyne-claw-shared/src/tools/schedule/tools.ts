import type { ToolDefinition, ToolExecutionContext } from "../types.js";
import { serviceFetch } from "../../mcp/outbound.js";
import { hasAnyMarker } from "../../text-refs.js";

export const SCHEDULE_CONFIG_SCHEMA = {
  XYNE_CLAW_AUTH_URL: {
    label: "Claw Auth Service URL",
    default: "http://localhost:3003",
    required: true as const,
    placeholder: "http://localhost:3003",
  },
};

export const scheduleTask: ToolDefinition = {
  slug: "schedule-task",
  name: "Schedule Task",
  description:
    "Schedule the agent to run a task in the future. " +
    "Use type='once' with delayMs for a one-shot delayed execution (e.g. 86400000 = 24 hours). " +
    "Use type='cron' with cronExpression for recurring execution. " +
    "IMPORTANT: cronExpression is interpreted in **Asia/Kolkata (IST)** — write the time the " +
    "user actually said. \"daily at 12 AM\" → '0 0 * * *'. \"weekdays at 9 AM\" → '0 9 * * 1-5'. " +
    "Do NOT convert to UTC; the backend pins the scheduler to IST. " +
    "\n\nBy default the scheduled run's result is posted back as a reply in the originating " +
    "thread — same as how the agent already responds in the current conversation. " +
    'ONLY set `replyMode = "channel"` when the user EXPLICITLY asks for the output to be ' +
    'posted as a top-level channel message (e.g. "post the result to the channel", "send it ' +
    'to #engineering", "don\'t reply in the thread, just post it"). Do not ask the user ' +
    "where to post — defaulting to thread is correct for the common case.",
  source: "custom:schedule",
  configSchema: SCHEDULE_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      task: {
        type: "string",
        description: "The task description for the future agent run",
      },
      type: {
        type: "string",
        enum: ["once", "cron"],
        description: "'once' for one-shot, 'cron' for recurring",
      },
      delayMs: {
        type: "number",
        description:
          "For type='once': delay in milliseconds (e.g. 86400000 for 24h, 3600000 for 1h)",
      },
      cronExpression: {
        type: "string",
        description:
          "For type='cron': standard 5-field cron expression (e.g. '0 9 * * 1-5')",
      },
      label: {
        type: "string",
        description: "Human-friendly name for this scheduled task",
      },
      maxRuns: {
        type: "number",
        description:
          "For type='cron': maximum number of runs before auto-completing. Omit for unlimited.",
      },
      replyMode: {
        type: "string",
        enum: ["thread", "channel"],
        description:
          "Optional. Defaults to 'thread' (reply in the originating conversation). Set to 'channel' ONLY when the user explicitly asked for a top-level channel post — do not infer or ask.",
      },
    },
    required: ["task", "type"],
  },
  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const meta = context.meta ?? {};
    const userId = meta["userId"];
    const agentSlug = meta["agentSlug"];

    if (!userId)
      return "Error: Cannot schedule — no user identity available in execution context.";
    if (!agentSlug)
      return "Error: Cannot schedule — no agent slug available in execution context.";

    const authUrl =
      context.config["XYNE_CLAW_AUTH_URL"] ?? "http://localhost:3003";
    const type = params["type"] as string;

    const body: Record<string, unknown> = {
      userId,
      agentSlug,
      task: params["task"],
      type,
      channelId: meta["channelId"],
      conversationId: meta["conversationId"],
      label: params["label"],
      replyMode: params["replyMode"] ?? "thread",
    };

    if (type === "once") {
      body["delayMs"] = params["delayMs"];
      body["maxRuns"] = 1;
    } else {
      body["cronExpression"] = params["cronExpression"];
      if (params["maxRuns"] != null) body["maxRuns"] = params["maxRuns"];
    }

    try {
      // claw-auth's /scheduled-jobs takes the runtime's service assertion plus
      // this run's session token, which names the user and agent (requireAgentRun).
      const url = `${authUrl}/claw/api/v1/scheduled-jobs`;
      const res = await serviceFetch(authUrl, url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(context.serviceAuth?.("POST", url) ?? {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });

      const data = (await res.json()) as {
        success: boolean;
        data?: { id: string; nextRunAt?: string; cronExpression?: string; status?: string; requiresApproval?: boolean };
        error?: string;
      };

      if (res.status === 404 && body["channelId"])
        return "Error scheduling task: not found. This agent or the user may not be in the attached channel: add the agent there, or ask again in a chat without the channel.";
      if (!data.success)
        return `Error scheduling task: ${data.error ?? "unknown error"}`;

      const job = data.data!;
      const label = (params["label"] as string) ?? (params["task"] as string);

      // Not armed on creation: claw-auth posts a card, and the job starts only
      // once a person approves it there.
      if (job.requiresApproval || job.status === "pending_approval") {
        return `"${label}" is NOT scheduled yet: it needs a person's approval. An approval card was posted in this Spaces thread, or as a direct message when there is no thread. The schedule starts only after they tap Approve (job ID: ${job.id}).`;
      }

      if (type === "once" && job.nextRunAt) {
        return `Scheduled "${label}" to run at ${new Date(job.nextRunAt).toLocaleString()} (job ID: ${job.id})`;
      }
      return `Scheduled recurring "${label}" with cron "${params["cronExpression"]}" (job ID: ${job.id})`;
    } catch (err) {
      return `Error scheduling task: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};

const INACTIVE_JOB_STATUSES = new Set(["cancelled", "completed"]);

type ListedScheduledJob = {
  id: string;
  label?: string | null;
  type?: string | null;
  status?: string | null;
  cronExpression?: string | null;
  nextRunAt?: string | null;
  task?: string | null;
  replyMode?: string | null;
  createdAt?: string | null;
};

/**
 * Backs scheduled-job-control action='list'. Reuses claw-auth's GET
 * /scheduled-jobs, which scopes to the user this run's token names
 * (scheduled-jobs.ts resolveScopedUserIdFilter). Filtered to the calling
 * agent so one agent never surfaces another agent's schedules.
 */
export async function listScheduledJobs(opts: {
  authUrl: string;
  serviceAuth?: ToolExecutionContext["serviceAuth"];
  userId: string;
  agentSlug: string;
  includeInactive: boolean;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<string> {
  const doFetch = opts.fetchImpl ?? ((url, init) => serviceFetch(opts.authUrl, url, init));
  const qs = new URLSearchParams({ userId: opts.userId, agentSlug: opts.agentSlug });
  try {
    const url = `${opts.authUrl}/claw/api/v1/scheduled-jobs?${qs.toString()}`;
    const res = await doFetch(url, {
      method: "GET",
      headers: { ...(opts.serviceAuth?.("GET", url) ?? {}) },
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => null)) as {
      success?: boolean;
      data?: ListedScheduledJob[];
      error?: string;
    } | null;
    if (!res.ok || !data?.success) {
      return `Error: Failed to list scheduled jobs: ${data?.error ?? res.statusText}`;
    }
    const jobs = (data.data ?? []).filter(
      (j) => opts.includeInactive || !INACTIVE_JOB_STATUSES.has(String(j.status ?? "")),
    );
    if (jobs.length === 0) {
      return opts.includeInactive
        ? "No scheduled jobs found for this user on this agent."
        : "No active or paused scheduled jobs found for this user on this agent.";
    }
    // A job's name and task are sealed: they come as markers the data plane fills only in that job's own runs.
    const sealed = jobs.some((j) => hasAnyMarker([j.label, j.task]));
    const lines = jobs.map((j) => {
      const when = j.type === "cron" && j.cronExpression ? `cron "${j.cronExpression}"` : "one-time";
      const next = j.nextRunAt ? `, next run ${j.nextRunAt}` : "";
      const task = j.task && !hasAnyMarker(j.task) ? ` — task: ${j.task.length > 160 ? `${j.task.slice(0, 157)}...` : j.task}` : "";
      const label = hasAnyMarker(j.label) ? "(name sealed)" : `"${j.label ?? "(no label)"}"`;
      return `- jobId: ${j.id} | ${label} | ${j.status ?? "unknown"} | ${when}${next}${task}`;
    });
    const note = sealed ? "Sealed names and tasks can't be read here: tell those jobs apart by their schedule, and ask the user which one they mean when that isn't enough (they see the names in Claw).\n" : "";
    return `Scheduled jobs (${jobs.length}):\n${lines.join("\n")}\n${note}Use one of these exact jobIds with action='pause' | 'cancel' | 'reschedule' | 'update'.`;
  } catch (err) {
    return `Error: Failed to list scheduled jobs: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export const scheduledJobControl: ToolDefinition = {
  slug: "scheduled-job-control",
  name: "Control Scheduled Job",
  description:
    "List, pause, cancel, reschedule, or update the current user's scheduled agent jobs. " +
    "Use action='list' (no jobId needed) to see the user's schedules on this agent with their job IDs — call it first whenever you do not already have the exact jobId (e.g. the user says 'stop my sneakers alert' or the chat was reset with /new). " +
    "When this tool is called from a scheduled-job run, use jobId='current' to control the schedule that triggered this turn. " +
    "Use action='pause' to temporarily stop future runs, action='cancel' to permanently stop future runs, action='reschedule' to ask for another time (pass 'cronExpression' for a recurring job, 'runAt' for a one-time job; the user approves it on a card, and until then the job keeps its time), and action='update' to rename it (pass 'label'). You can't resume a paused job: its owner does that in the agent's schedules in Spaces. The task can't be changed, as a person approved that exact text: cancel the job and schedule a new one. " +
    "Only control jobs owned by the current user/agent; never guess job IDs — list first.",
  source: "custom:schedule",
  configSchema: SCHEDULE_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "pause", "cancel", "reschedule", "update"],
        description:
          "The action to apply. Use 'list' to find the user's jobs and their IDs. Use 'update' to change the job's label.",
      },
      jobId: {
        type: "string",
        description:
          "Scheduled job id, or 'current' when running inside that scheduled job. Not needed for action='list'.",
      },
      reason: {
        type: "string",
        description: "Optional human-readable reason for audit/logging",
      },
      label: {
        type: "string",
        description:
          "For action='update': the job's new human-friendly label.",
      },
      cronExpression: {
        type: "string",
        description:
          "For action='reschedule' of a recurring job: its new 5-field cron expression, in Asia/Kolkata (IST), e.g. '0 10 * * *'.",
      },
      runAt: {
        type: "string",
        description:
          "For action='reschedule' of a one-time job: its new date and time with the offset, e.g. '2026-05-26T19:30:00+05:30'.",
      },
      includeInactive: {
        type: "boolean",
        description:
          "For action='list': also include cancelled and completed jobs. Defaults to false (active, paused and pending-approval only).",
      },
    },
    required: ["action"],
  },
  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const meta = context.meta ?? {};
    const userId = meta["userId"];
    const agentSlug = meta["agentSlug"];

    if (!userId)
      return "Error: Cannot control scheduled job — no user identity available in execution context.";
    if (!agentSlug)
      return "Error: Cannot control scheduled job — no agent slug available in execution context.";

    const action = params["action"] as string;
    if (!["list", "pause", "cancel", "reschedule", "update"].includes(action)) {
      return "Error: action must be one of list, pause, cancel, reschedule, or update. A paused job is resumed by its owner in the agent's schedules in Spaces.";
    }

    if (action === "list") {
      return listScheduledJobs({
        authUrl: context.config["XYNE_CLAW_AUTH_URL"] ?? "http://localhost:3003",
        ...(context.serviceAuth ? { serviceAuth: context.serviceAuth } : {}),
        userId: String(userId),
        agentSlug: String(agentSlug),
        includeInactive: params["includeInactive"] === true,
      });
    }
    if (action === "update" && params["label"] == null) {
      return "Error: action='update' requires 'label'. A job's task can't be changed: cancel it and schedule a new one.";
    }

    if (action === "reschedule" && params["cronExpression"] == null && params["runAt"] == null) {
      return "Error: action='reschedule' requires 'cronExpression' (recurring job) or 'runAt' (one-time job).";
    }

    const requestedJobId = String(params["jobId"] ?? "").trim();
    // meta.scheduledJobId is the primary signal, but it has been observed
    // missing on genuinely scheduled runs (2026-08-29: run 9feed6bf,
    // triggerSource=scheduled with scheduledJobId on the AgentRun row, still
    // failed to resolve jobId='current'). The scheduler names every such run
    // `scheduled_<jobId>_<firedAt>` (scheduled-jobs-worker.ts), so recover the
    // id from the conversation when the meta key did not survive the dispatch.
    const conversationJobId = /^scheduled_(.+)_\d+$/.exec(
      String(meta["conversationId"] ?? ""),
    )?.[1];
    const currentScheduledJobId = meta["scheduledJobId"] ?? conversationJobId;
    const jobId =
      requestedJobId === "current" ? currentScheduledJobId : requestedJobId;
    if (!jobId) {
      return requestedJobId === "current"
        ? "Error: This run is not associated with a scheduled job, so jobId='current' cannot be resolved."
        : "Error: jobId is required.";
    }

    const authUrl =
      context.config["XYNE_CLAW_AUTH_URL"] ?? "http://localhost:3003";

    try {
      const controlUrl = `${authUrl}/claw/api/v1/scheduled-jobs/${encodeURIComponent(jobId)}/${action}`;
      const res = await serviceFetch(
        authUrl,
        controlUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(context.serviceAuth?.("POST", controlUrl) ?? {}),
          },
          body: JSON.stringify({
            userId,
            agentSlug,
            reason: params["reason"],
            currentScheduledJobId,
            ...(action === "update"
              ? { label: params["label"] }
              : {}),
            ...(action === "reschedule"
              ? { cronExpression: params["cronExpression"], runAt: params["runAt"] }
              : {}),
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );

      const data = (await res.json().catch(() => null)) as {
        success?: boolean;
        data?: { id?: string; status?: string; card?: string };
        error?: string;
      } | null;

      if (!res.ok || !data?.success) {
        return `Error: Failed to ${action} scheduled job ${jobId}: ${data?.error ?? res.statusText}`;
      }

      if (action === "update") {
        return `Updated scheduled job ${jobId} (new label).`;
      }
      if (action === "reschedule") {
        return `The job is NOT moved yet: its owner has to approve the new time on a card, posted ${data.data?.card === "thread" ? "in this thread" : "to them as a direct message in Spaces"}. Until then job ${jobId} keeps its old time.`;
      }
      const status =
        data.data?.status ??
        (action === "pause" ? "paused" : "cancelled");
      return `Scheduled job ${jobId} is now ${status}.`;
    } catch (err) {
      return `Error: Failed to ${action} scheduled job: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
};
