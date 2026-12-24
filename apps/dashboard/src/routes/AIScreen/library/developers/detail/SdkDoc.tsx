import { type ReactElement } from 'react';
import { spacesBaseUrl } from '../developerTools';
import {
  Callout,
  CodeBlock,
  DocSection,
  FeatureGrid,
  InlineCode,
  RefTable,
  StatRow,
  Step,
  Text,
} from './docPrimitives';
import { WhichToolCompare } from './WhichToolCompare';

/**
 * The resources most apps start with — a curated few, not the full surface, so
 * this list doesn't need updating as the SDK grows. The npm README has them all.
 */
const RESOURCES: { name: string; description: string }[] = [
  { name: 'users', description: 'The signed-in user and people profiles.' },
  { name: 'search', description: 'Full-text search across everything the user can see.' },
  { name: 'channels', description: 'Membership, settings, participants, sidebar sections.' },
  { name: 'conversations', description: 'Threads: listing, reading, pinning, subscriptions.' },
  { name: 'messages', description: 'Messages, reactions, drafts and scheduled sends.' },
  { name: 'tickets', description: 'Tickets, sub-tickets, tags, references and approvals.' },
  { name: 'canvases', description: 'Canvases: content, sharing, comments, versions, folders.' },
  // Coming in 0.5.0: Claw.
  // {
  //   name: 'claw',
  //   description:
  //     'Xyne Claw: build agents, subagents and skills, stream or poll runs, memory, chat and schedules.',
  // },
];

export function SdkDoc(): ReactElement {
  const baseUrl = spacesBaseUrl();

  const quickStart = `import { createClient } from '@xyne/spaces-sdk';
import { terminalCodePrompt } from '@xyne/spaces-sdk/node';

const sdk = createClient({ baseUrl: '${baseUrl}' });

// The first time only: prints a link and a short code; the user approves in the browser.
// Spaces may then email a 6-digit code, which the terminal asks for.
if (!(await sdk.credentials.isSignedIn())) {
  await sdk.credentials.login({ openBrowser: true, onVerificationCode: terminalCodePrompt() });
}

const me = await sdk.users.me();
console.log(\`Signed in as \${me.email}\`);`;

  return (
    <>
      <StatRow
        stats={[
          { value: 'Typed', label: 'every read and write the app performs' },
          { value: 'SSO', label: 'sign-in, no keys to manage' },
          { value: '0', label: 'runtime dependencies' },
          { value: 'Node + web', label: 'runs in Node 19+ and browsers' },
        ]}
      />

      <DocSection
        eyebrow='Is this the right tool?'
        title='For apps that run outside Spaces'
        intro='Building something that lives inside Spaces instead? That is what the CLI is for.'
      >
        <WhichToolCompare current='sdk' />
      </DocSection>

      <DocSection
        eyebrow='What you can build'
        title='Everything the Spaces app does, from your own code'
        intro='Every read and write the product performs is a typed method, and every call runs as the signed-in user with their permissions.'
      >
        <FeatureGrid
          features={[
            {
              title: 'Bots and integrations',
              body: 'Post into threads when a deploy fails, a build finishes or an alert fires.',
              example: "await sdk.messages.send({ conversationId, content: 'Deploy is green.' });",
            },
            {
              title: 'Search-powered tools',
              body: 'Ranked search across messages, tickets, canvases, calls and people.',
              example: "await sdk.search.query({ q: 'rate limiting' });",
            },
            {
              title: 'Ticket workflows',
              body: 'Create, assign and tag tickets from your own forms, scripts or pipelines.',
              example: 'await sdk.tickets.assign(ticketId, userId);',
            },
            {
              title: 'Living documents',
              body: 'Create and update canvases from markdown: reports, release notes, runbooks.',
              example: 'await sdk.canvases.createFromMarkdown({ title, markdown });',
            },
          ]}
        />
      </DocSection>

      <DocSection eyebrow='Get started' title='From install to first call'>
        <div className='flex flex-col'>
          <Step n={1} title='Install from npm'>
            <CodeBlock code='pnpm add @xyne/spaces-sdk' trackName='Spaces SDK: copy install' />
            <Text>
              Version 0.4.0 or later: it encrypts what your app reads and sends between it and
              Spaces, and can verify a new sign-in with the code Spaces emails, which earlier
              versions cannot. Versions before 0.3 use an API that is switched off.
            </Text>
          </Step>
          <Step n={2} title='Sign the user in with Xyne SSO'>
            <Text>
              Your app never handles a password or a key. The user approves the sign-in in their
              browser, after checking the code on the page matches the one your app shows. Your
              Spaces URL is filled in below.
            </Text>
            <CodeBlock code={quickStart} trackName='Spaces SDK: copy quick start' />
            <Text>
              Where Spaces requires it, each new sign-in is verified with a 6-digit code emailed to
              the user; without a way to ask for it, requests fail with{' '}
              <InlineCode>verification_required</InlineCode>. A process with no terminal can use{' '}
              <InlineCode>browserCodePrompt()</InlineCode>, which opens a one-time page on the
              computer. If the code is not entered, the sign-in stays saved, and{' '}
              <InlineCode>sdk.credentials.verifyKey()</InlineCode> asks again without signing in
              again.
            </Text>
          </Step>
          <Step n={3} title='The sign-in keeps itself'>
            <Text>
              The client keeps the sign-in, the session and its encryption key, in the
              computer&apos;s credential store: the macOS Keychain, Windows DPAPI or the Linux
              keyring in Node.js, and IndexedDB in a browser. Nothing is written to a file. The next
              run uses it without signing in again, and the client renews it for as long as a Spaces
              browser login lasts. Every process on the computer with the same{' '}
              <InlineCode>credentialScope</InlineCode> shares one sign-in.
            </Text>
            <Text>
              Choose the store with <InlineCode>credentialStore</InlineCode>, for example{' '}
              <InlineCode>&apos;memory&apos;</InlineCode> in tests (CI uses memory by itself), or
              pass your own, such as a vault. A store the computer does not have is an error, never
              swapped for another. <InlineCode>sdk.credentials.logout()</InlineCode> ends the
              sign-in and removes it.
            </Text>
            <Callout>
              Treat the sign-in like a password: it can do anything the user can. Managing a{' '}
              <InlineCode>session</InlineCode> yourself instead? Pass it to{' '}
              <InlineCode>createClient</InlineCode> and save each renewal from{' '}
              <InlineCode>onSessionRefreshed</InlineCode>; such a client keeps its encryption key in
              memory, so use one client per session at a time.
            </Callout>
          </Step>
        </div>
      </DocSection>

      <DocSection
        eyebrow='Reference'
        title='Resources'
        intro={
          <>
            Each is a property on the client, for example <InlineCode>sdk.tickets</InlineCode>.
            These are the ones most apps start with.
          </>
        }
      >
        <RefTable
          rows={RESOURCES.map(r => ({ name: `sdk.${r.name}`, description: r.description }))}
        />
        <a
          href='https://www.npmjs.com/package/@xyne/spaces-sdk'
          target='_blank'
          rel='noreferrer'
          data-track-category='Developer tools'
          data-track-name='Spaces SDK: see all resources'
          className='w-fit text-sm text-primary hover:underline'
        >
          …and many more: calls, forms, boards, automations, dashboards and others. See the full API
          on npm →
        </a>
      </DocSection>
    </>
  );
}
