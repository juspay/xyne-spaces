import { type ReactElement } from 'react';
import { spacesBaseUrl } from '../developerTools';
import { McpSignIn } from './McpSignIn';
import {
  Callout,
  CodeBlock,
  DocSection,
  FeatureGrid,
  InlineCode,
  RefTable,
  StatRow,
  Step,
  Tabs,
  Text,
} from './docPrimitives';

interface McpTool {
  name: string;
  description: string;
  write?: boolean;
}

/** Every tool the server exposes, grouped as the agent meets them. */
const TOOL_GROUPS: { label: string; tools: McpTool[] }[] = [
  {
    label: 'Identity and search',
    tools: [
      {
        name: 'spaces_login',
        description: 'Sign in with Xyne SSO, or verify a sign-in with its emailed code.',
      },
      { name: 'spaces_whoami', description: 'Who the session acts as, and when it expires.' },
      {
        name: 'spaces_search',
        description:
          'Full-text search across messages, tickets, channels, files, calls, emails, canvases and people.',
      },
      { name: 'spaces_users_list', description: 'Find people and their user ids.' },
    ],
  },
  {
    label: 'Channels, threads and messages',
    tools: [
      { name: 'spaces_channels_list', description: 'Channels you can see, with their ids.' },
      { name: 'spaces_channel_participants', description: "A channel's members and their roles." },
      { name: 'spaces_threads_list', description: 'Recent threads in a channel.' },
      { name: 'spaces_thread_get', description: 'One thread: opening message and participants.' },
      { name: 'spaces_messages_list', description: 'Every message in a thread, in full.' },
      { name: 'spaces_user_messages', description: 'What one person wrote, across Spaces.' },
      { name: 'spaces_drafts_list', description: 'Your unsent drafts.' },
      { name: 'spaces_channel_create', description: 'Create a channel.', write: true },
      { name: 'spaces_thread_create', description: 'Start a new thread.', write: true },
      { name: 'spaces_message_send', description: 'Reply in an existing thread.', write: true },
      { name: 'spaces_message_update', description: 'Edit a message you sent.', write: true },
      { name: 'spaces_message_react', description: 'Add or remove a reaction.', write: true },
    ],
  },
  {
    label: 'Tickets and projects',
    tools: [
      { name: 'spaces_tickets_list', description: 'Tickets for a project, board or person.' },
      { name: 'spaces_tickets_search', description: 'Find tickets by key or title.' },
      { name: 'spaces_ticket_get', description: 'One ticket in full.' },
      { name: 'spaces_ticket_activities', description: "A ticket's change history." },
      { name: 'spaces_projects_list', description: 'Projects and their ticket-key prefixes.' },
      { name: 'spaces_board_stages', description: "A project's boards and their stages." },
      { name: 'spaces_ticket_create', description: 'Create a ticket.', write: true },
      { name: 'spaces_ticket_update', description: 'Change ticket fields.', write: true },
      {
        name: 'spaces_ticket_transition',
        description: 'Move a ticket to another stage.',
        write: true,
      },
      {
        name: 'spaces_ticket_link_sub_ticket',
        description: 'Make an existing ticket a sub-ticket of another.',
        write: true,
      },
      {
        name: 'spaces_ticket_unlink_sub_ticket',
        description: 'Detach a sub-ticket from its parent.',
        write: true,
      },
    ],
  },
  {
    label: 'Everything else',
    tools: [
      { name: 'spaces_notifications_list', description: 'Mentions, replies and ticket changes.' },
      { name: 'spaces_emails_list', description: 'Emails in a support desk or shared inbox.' },
      { name: 'spaces_calls_list', description: 'Calls and meetings.' },
      { name: 'spaces_canvases_list', description: 'Canvases: design notes, RFCs, meeting notes.' },
      { name: 'spaces_canvas_get', description: 'One canvas, as markdown.' },
      { name: 'spaces_canvas_create', description: 'Create a canvas from markdown.', write: true },
      {
        name: 'spaces_canvas_update',
        description: "Replace a canvas's content with new markdown.",
        write: true,
      },
      {
        name: 'spaces_canvas_create',
        description: 'A new canvas from markdown, private unless you share it.',
        write: true,
      },
      {
        name: 'spaces_canvas_update',
        description: 'Replace a canvas’s body with new markdown.',
        write: true,
      },
      {
        name: 'spaces_notifications_mark_read',
        description: 'Mark a notification as read.',
        write: true,
      },
    ],
  },
  {
    label: 'Xyne Claw agents',
    tools: [
      {
        name: 'spaces_claw_list_agents',
        description: 'Claw agents you can see, and which ones can be run.',
      },
      {
        name: 'spaces_claw_agent_get',
        description: 'One agent in full: prompt, model, tools, skills, connections, sharing.',
      },
      { name: 'spaces_claw_subagents', description: 'Subagents, or one in full.' },
      { name: 'spaces_claw_skills', description: 'Skills, or one with its SKILL.md and files.' },
      { name: 'spaces_claw_tools_search', description: 'Tools an agent can be given.' },
      { name: 'spaces_claw_runs', description: 'Your run history, by agent or status.' },
      {
        name: 'spaces_claw_get_run',
        description: 'One run: status, result, tools used, tokens, time.',
      },
      { name: 'spaces_claw_conversations', description: 'Your Claw chats, or one’s messages.' },
      {
        name: 'spaces_claw_memory',
        description: 'What the Digital Twin remembers about you, or would recall for a question.',
      },
      { name: 'spaces_claw_schedules', description: 'Scheduled agent jobs.' },
      {
        name: 'spaces_claw_run',
        description:
          'Hand a task to a Claw agent and wait for the answer, or continue a conversation.',
        write: true,
      },
      { name: 'spaces_claw_run_cancel', description: 'Stop a run.', write: true },
      {
        name: 'spaces_claw_agent_create',
        description: 'Create an agent, with skills and tools attached.',
        write: true,
      },
      {
        name: 'spaces_claw_agent_update',
        description: 'Change an agent and attach or detach skills and tools, in one call.',
        write: true,
      },
      {
        name: 'spaces_claw_agent_share',
        description: 'Share, unshare or hand over an agent, by email.',
        write: true,
      },
      {
        name: 'spaces_claw_subagent_upsert',
        description: 'Create or update a subagent.',
        write: true,
      },
      {
        name: 'spaces_claw_skill_upsert',
        description: 'Create or update a skill and its files.',
        write: true,
      },
      {
        name: 'spaces_claw_schedule',
        description:
          'Pause or cancel a scheduled job (set one up, change or resume it in Xyne Spaces).',
        write: true,
      },
      {
        name: 'spaces_claw_delete',
        description: 'Delete an agent, subagent, skill or scheduled job.',
        write: true,
      },
    ],
  },
];

const ALL_TOOLS = TOOL_GROUPS.flatMap(group => group.tools);
const WRITE_COUNT = ALL_TOOLS.filter(tool => tool.write).length;

const SERVER_NAME = 'xyne-spaces';
const MCP_PACKAGE = '@xyne/spaces-mcp';
/** Placeholder for the folder holding `node` and `npx`, e.g. /opt/homebrew/bin. */
const NODE_BIN = '<node-folder>';
const SETUP_OPTIONS = [
  'Claude Code',
  'Cursor',
  'VS Code',
  'Claude Desktop and others',
  'In the xyne-spaces repo',
] as const;

/** How every client launches the published server, pointed at this deployment. */
function serverConfig(baseUrl: string): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  return { command: 'npx', args: ['-y', MCP_PACKAGE], env: { XYNE_SPACES_BASE_URL: baseUrl } };
}

/** Cursor's install deep link takes the server config as base64 JSON. */
function cursorInstallUrl(baseUrl: string): string {
  const config = btoa(JSON.stringify(serverConfig(baseUrl)));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(config)}`;
}

/** VS Code's install deep link takes the named server config as URL-encoded JSON. */
function vscodeInstallUrl(baseUrl: string): string {
  const config = { name: SERVER_NAME, type: 'stdio', ...serverConfig(baseUrl) };
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(config))}`;
}

function InstallLink({
  href,
  label,
  trackName,
}: {
  href: string;
  label: string;
  trackName: string;
}): ReactElement {
  return (
    <a
      href={href}
      data-track-category='Developer tools'
      data-track-name={trackName}
      className='flex h-8 w-fit items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90'
    >
      {label}
    </a>
  );
}

function ConnectInstructions({ option }: { option: (typeof SETUP_OPTIONS)[number] }): ReactElement {
  const baseUrl = spacesBaseUrl();
  if (option === 'In the xyne-spaces repo') {
    return (
      <Text>
        Nothing to do. The repo&apos;s <InlineCode>.mcp.json</InlineCode> registers the server,
        running the latest release from npm, so an agent opened at the repo root already has it. It
        uses the Spaces address saved in <InlineCode>~/.xyne/agent/spaces.json</InlineCode>, which
        signing in from the desktop app sets; otherwise start your agent with{' '}
        <InlineCode>XYNE_SPACES_BASE_URL={baseUrl}</InlineCode> set.
      </Text>
    );
  }
  if (option === 'Claude Code') {
    return (
      <>
        <Text>Run this once. It adds the server to every project:</Text>
        <CodeBlock
          code={`claude mcp add --scope user ${SERVER_NAME} \\\n  --env XYNE_SPACES_BASE_URL=${baseUrl} \\\n  -- npx -y ${MCP_PACKAGE}`}
          trackName='Spaces MCP: copy Claude Code command'
        />
      </>
    );
  }
  if (option === 'Cursor') {
    return (
      <>
        <Text>Click to add it to Cursor, then confirm the install in Cursor:</Text>
        <InstallLink
          href={cursorInstallUrl(baseUrl)}
          label='Add to Cursor'
          trackName='Spaces MCP: install in Cursor'
        />
      </>
    );
  }
  if (option === 'VS Code') {
    return (
      <>
        <Text>
          Click to add it to VS Code, then confirm the install. Its tools are used in Copilot&apos;s
          agent mode.
        </Text>
        <InstallLink
          href={vscodeInstallUrl(baseUrl)}
          label='Add to VS Code'
          trackName='Spaces MCP: install in VS Code'
        />
      </>
    );
  }
  // Apps opened from the Dock do not get the terminal's PATH, so `npx` alone is
  // often not found. `npx` also starts `node` through PATH, so the full path
  // to `npx` is not enough on its own: Node's folder goes on PATH as well.
  const config = JSON.stringify(
    {
      mcpServers: {
        [SERVER_NAME]: {
          command: `${NODE_BIN}/npx`,
          args: ['-y', MCP_PACKAGE],
          env: { XYNE_SPACES_BASE_URL: baseUrl, PATH: `${NODE_BIN}:/usr/bin:/bin` },
        },
      },
    },
    null,
    2,
  );
  return (
    <>
      <Text>Find the folder Node is installed in by running this in a terminal:</Text>
      <CodeBlock code='dirname "$(which npx)"' trackName='Spaces MCP: copy find node folder' />
      <Text>
        Add the config below to your client&apos;s MCP config, replacing both{' '}
        <InlineCode>{NODE_BIN}</InlineCode> with what that printed, then quit and reopen the client.
        In Claude Desktop that is Settings → Developer → Edit Config; for Windsurf, Zed or Continue
        it is the client&apos;s own MCP config file.
      </Text>
      <CodeBlock code={config} trackName='Spaces MCP: copy client config' />
    </>
  );
}

export function McpDoc(): ReactElement {
  return (
    <>
      <Callout>
        <strong>Version 0.5.0: Xyne Claw is back.</strong> Your agent can run Claw agents and read
        their answers and history, and build agents, subagents and skills. A run&apos;s task and
        answer, its history and agents&apos; prompts are sealed between your computer and the part
        of Claw that runs the agent, so Claw asks you to approve this computer once, with your
        passkey, and again every 30 days. The setup below runs the latest release from npm: restart
        your agent to pick it up, then sign in again (step 2) to approve Claw on the same page.
        Everything else works as before, with or without Claw. Since 0.4.0, where Spaces asks for
        it, a new sign-in is verified with a 6-digit code emailed to you, and your agents can create
        and update canvases. If a tool says this computer must be verified, ask the agent to run{' '}
        <InlineCode>spaces_login</InlineCode>.
      </Callout>

      <StatRow
        stats={[
          { value: String(ALL_TOOLS.length), label: 'tools' },
          { value: String(ALL_TOOLS.length - WRITE_COUNT), label: 'read tools, on by default' },
          { value: String(WRITE_COUNT), label: 'write tools, opt-in' },
          { value: 'SSO', label: 'sign-in, no keys to manage' },
        ]}
      />

      <DocSection
        eyebrow='Why use it'
        title='Your coding agent, with Spaces context'
        intro='Ask in plain language. The agent picks the tools, reads what it needs and answers with real links and ids.'
      >
        <FeatureGrid
          features={[
            {
              title: 'Catch up without opening Spaces',
              body: 'Summarise a channel, a thread or your notifications, or search everything you can see, while you stay in the editor.',
              example: '“What did I miss in #deployments since yesterday?”',
            },
            {
              title: 'Work from tickets',
              body: 'Read a ticket and its history, then fix the bug it describes, with the context in hand.',
              example: '“Read XYNE-1234 and find the code it is about.”',
            },
            {
              title: 'Read and write canvases (with writes on)',
              body: 'Pull a design note into the conversation, or turn what you worked out into a canvas for the team.',
              example: '“Write this plan up as a canvas in #platform.”',
            },
            {
              title: 'Build and run Claw agents',
              body: 'Hand work to a Claw agent and read its answer, or create and tune agents, skills and subagents from the editor.',
              example:
                '“Make a release-notes agent with the changelog skill and run it on this branch.”',
            },
            {
              title: 'Close the loop (with writes on)',
              body: 'Post the fix summary in the thread, move the ticket to review, react to a message.',
              example: '“Reply in that thread with what changed, then move the ticket to Review.”',
            },
          ]}
        />
      </DocSection>

      <DocSection eyebrow='Get started' title='Set up in three steps'>
        <Callout>
          The server is published on npm as <InlineCode>{MCP_PACKAGE}</InlineCode> and your agent
          runs it with <InlineCode>npx</InlineCode>, so there is nothing to clone or build. You need{' '}
          <strong>Node.js 22</strong> or later.
        </Callout>
        <div className='flex flex-col'>
          <Step n={1} title='Connect it to your agent'>
            <Tabs
              options={SETUP_OPTIONS}
              trackPrefix='Spaces MCP setup'
              render={option => <ConnectInstructions option={option} />}
            />
          </Step>
          <Step n={2} title='Sign in with Xyne SSO'>
            <McpSignIn />
            <Text>
              <strong>For the Claw tools</strong>, approve this computer for Claw too. When you sign
              in with <InlineCode>spaces_login</InlineCode> or the <InlineCode>login</InlineCode>{' '}
              command, the approval page offers it once the sign-in is approved: enter the
              8-character code shown with the link, and confirm with your passkey.{' '}
              <strong>Not now</strong> skips it, and every other tool works either way. A Claw tool
              used on a computer that is not approved answers with a link to approve it and the code
              to enter there.
            </Text>
          </Step>
          <Step n={3} title='Choose what it may do'>
            <Text>
              It starts <strong>read-only</strong>. To let your agents send messages, create threads
              and update tickets, run this in a terminal:
            </Text>
            <CodeBlock
              code={`npx -y ${MCP_PACKAGE} writes on`}
              trackName='Spaces MCP: copy enable writes'
            />
            <Text>
              It applies to every agent on this computer, and agents already running pick it up
              without a restart. <InlineCode>writes off</InlineCode> makes them read-only again, and{' '}
              <InlineCode>writes</InlineCode> on its own shows the current setting. Writes are real
              and immediate, and other people see them.
            </Text>
          </Step>
        </div>
      </DocSection>

      <DocSection
        eyebrow='Reference'
        title='Every tool'
        intro='Tools marked “write” only appear once writes are turned on.'
      >
        {TOOL_GROUPS.map(group => (
          <div key={group.label} className='flex flex-col gap-2'>
            <span className='text-xs font-medium text-muted-foreground'>{group.label}</span>
            <RefTable
              rows={group.tools.map(tool => ({
                name: tool.name,
                description: tool.description,
                ...(tool.write ? { tag: { label: 'write', write: true } } : {}),
              }))}
            />
          </div>
        ))}
      </DocSection>
    </>
  );
}
