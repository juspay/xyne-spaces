import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { APIResponse, Page } from '@playwright/test';
import { Step } from 'gauge-ts';
import { config } from '@/config';
import {
  assertNetNewChannelAlias,
  baselineChannelFor,
  isBaselineChannelKey,
  isBaselineProjectKey,
  loadBaselineFixtureRegistry,
} from '@/fixtures/baseline';
import { buildRandomSuffix, getStoredUser } from '@/fixtures/fixture-helpers';
import { getUserCatalogEntry } from '@/fixtures/user-catalog';
import { type StoredUser, testContext } from '@/tests/shared/runtime/test-context';
import {
  assertValidChannelAlias,
  assertValidProjectAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

interface AuthResponseUser {
  id?: unknown;
  email?: unknown;
  name?: unknown;
  profilePictureUrl?: unknown;
  workspaceId?: unknown;
}

function postTestLogin(
  page: Page,
  params: URLSearchParams,
  deviceKey: string
): Promise<APIResponse> {
  return page.request.post(`${config.dashboard.baseUrl}/api/test/auth/login?${params.toString()}`, {
    data: {},
    timeout: 60000,
    headers: { 'x-device-id': deviceKey },
  });
}

function assertString(value: unknown, label: string): asserts value is string {
  assert.equal(typeof value, 'string', `Expected ${label} to be a string.`);
}

interface AuthResponseBody {
  user?: AuthResponseUser;
}

function buildSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

export default class ProjectSteps {
  // ===========================================
  // SETUP
  // ===========================================

  private async loginAndStoreUser(userAlias: string, setAsNewUser: boolean): Promise<void> {
    assertValidUserAlias(userAlias);

    const existingUser = testContext.storedUsers.get(userAlias);
    if (
      existingUser &&
      !setAsNewUser &&
      typeof existingUser.id === 'string' &&
      existingUser.id.length > 0
    ) {
      return;
    }

    const catalogUser = getUserCatalogEntry(userAlias);
    const params = new URLSearchParams({
      email: catalogUser.email,
      setAsNewUser: String(setAsNewUser),
    });
    if (catalogUser.workspace) {
      params.set('workspace', catalogUser.workspace);
    }

    const page = testContext.activePage;
    // Hit the test auth endpoint directly instead of clicking "Sign in with
    // Google": the dashboard only intercepts that button in test mode, so
    // against a plain dev server it redirects to real Google OAuth. The
    // session cookie lands in this browser context, same as the UI flow.
    // The backend binds the login session to x-device-id; the dashboard reuses it from localStorage `xd`.
    const deviceKey = randomUUID();
    // A 5xx is the backend timing out its login transaction while the test database is busy;
    // the same request succeeds a moment later. Logging in again on one device replaces its session.
    let response = await postTestLogin(page, params, deviceKey);
    for (let attempt = 2; attempt <= 3 && response.status() >= 500; attempt++) {
      await page.waitForTimeout(2000);
      response = await postTestLogin(page, params, deviceKey);
    }
    assert.equal(
      response.ok(),
      true,
      `loginAndStoreUser('${userAlias}'): test login failed with status ${response.status()}.`
    );
    const body = (await response.json().catch(() => null)) as AuthResponseBody | null;
    const user = body?.user;

    assert.ok(user, 'Expected auth response to contain user data.');
    assertString(user.id, 'auth response user.id');
    assertString(user.email, 'auth response user.email');
    assertString(user.name, 'auth response user.name');

    // Land on a static same-origin file so storage can be seeded before the app mounts.
    await page.goto(`${config.dashboard.baseUrl}/version.json`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await page.evaluate(
      ({ userId, userEmail, skipOnboarding, deviceKey }) => {
        localStorage.setItem('xd', deviceKey);
        localStorage.setItem('user_id', userId);
        localStorage.setItem('user_email', userEmail);
        if (skipOnboarding) {
          // Existing-user scenarios intentionally skip AI onboarding so the
          // destination page never mounts the overlay.
          localStorage.setItem('xyne-ai-onboarding-completed', 'true');
          localStorage.removeItem('xyne-ai-onboarding-active');
          sessionStorage.removeItem('xyne-ai-onboarding-pending');
        }
      },
      { userId: user.id, userEmail: user.email, skipOnboarding: !setAsNewUser, deviceKey }
    );
    try {
      await page.goto(`${config.dashboard.baseUrl}/`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
    } catch (error) {
      // The app can start its own redirect before this load commits, which aborts
      // the goto; the redirect still lands in the app, so wait for it instead.
      if (!String(error).includes('net::ERR_ABORTED')) {
        throw error;
      }
      await page.waitForLoadState('domcontentloaded', { timeout: 60000 });
    }

    const previous = testContext.storedUsers.get(userAlias);
    const storedUser: StoredUser = {
      alias: catalogUser.alias,
      role: catalogUser.role,
      id: user.id,
      email: user.email,
      name: user.name || catalogUser.alias,
      workspaceId: typeof user.workspaceId === 'string' ? user.workspaceId : undefined,
      profilePictureUrl:
        typeof user.profilePictureUrl === 'string' ? user.profilePictureUrl : undefined,
      projects: previous?.projects ?? {},
      channels: previous?.channels ?? {},
      dms: previous?.dms ?? {},
      tickets: previous?.tickets ?? {},
      userGroups: previous?.userGroups ?? {},
    };

    testContext.storedUsers.set(userAlias, storedUser);
  }

  private buildNetNewChannelFixture(userAlias: string, channelAlias: string): void {
    assertValidUserAlias(userAlias);
    assertNetNewChannelAlias(channelAlias);

    const user = getStoredUser(userAlias);

    if (user.channels[channelAlias]) {
      return;
    }

    const userSlug = buildSlug(user.name || user.email || user.id || 'user');
    const suffix = buildRandomSuffix();
    const channelName = `${userSlug}-channel-${suffix}`;

    user.channels[channelAlias] = { name: channelName, messages: {} };
  }

  @Step('logging in as user <userAlias>')
  public async loginUserWithExistingAccount(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);

    await this.loginAndStoreUser(userAlias, false);
  }

  @Step('logging in as user <userAlias> as a new user')
  public async loginUserAsNewAccount(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);

    await this.loginAndStoreUser(userAlias, true);
  }

  @Step('ensuring project <projectAlias> exists in fixture for user <userAlias>')
  public async ensureProjectExistsInFixture(
    projectAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidProjectAlias(projectAlias);
    assertValidUserAlias(userAlias);

    getUserCatalogEntry(userAlias);
    const user = getStoredUser(userAlias);

    if (user.projects[projectAlias]) {
      return;
    }

    if (isBaselineProjectKey(projectAlias)) {
      const registry = await loadBaselineFixtureRegistry();
      user.projects[projectAlias] = {
        id: registry.project.id,
        name: registry.project.name,
        code: registry.project.code,
        description: registry.project.description,
      };
      return;
    }

    throw new Error(
      `Project "${projectAlias}" is not stored and is not a baseline key. Use the create flow for net-new projects.`
    );
  }

  @Step('generating net-new project details <projectAlias> for user <userAlias>')
  public async generateNetNewProjectDetails(
    projectAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidProjectAlias(projectAlias);
    assertValidUserAlias(userAlias);

    const user = getStoredUser(userAlias);

    if (user.projects[projectAlias]) {
      return;
    }

    const userSlug = buildSlug(user.name || user.email || user.id || 'user');
    const suffix = buildRandomSuffix();
    const projectName = `${userSlug}-project-${suffix}`;
    const projectCode = `PR${suffix.toUpperCase()}`;
    const projectDescription = `project-${suffix}`;

    user.projects[projectAlias] = {
      name: projectName,
      code: projectCode,
      description: projectDescription,
    };
  }

  @Step('ensuring channel <channelAlias> exists in fixture for user <userAlias>')
  public async ensureChannelExistsInFixture(
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    getUserCatalogEntry(userAlias);

    const user = getStoredUser(userAlias);

    if (user.channels[channelAlias]) {
      return;
    }

    if (isBaselineChannelKey(channelAlias)) {
      const baselineChannel = baselineChannelFor(await loadBaselineFixtureRegistry(), channelAlias);
      assert.ok(baselineChannel, `Baseline fixture registry has no ${channelAlias}.`);
      user.channels[channelAlias] = {
        id: baselineChannel.id,
        name: baselineChannel.name,
        url: baselineChannel.url,
        messages: {},
      };
      return;
    }

    throw new Error(
      `Channel "${channelAlias}" is not stored and is not a baseline key. Use the create flow for net-new channels.`
    );
  }

  @Step('generating net-new channel details <channelAlias> for user <userAlias>')
  public async generateNetNewChannelDetails(
    channelAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    this.buildNetNewChannelFixture(userAlias, channelAlias);
  }

  @Step('capturing created channel details for user <userAlias> channel <channelAlias>')
  public async waitForChannelCreationComplete(
    userAlias: string,
    channelAlias: string
  ): Promise<void> {
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);

    const user = getStoredUser(userAlias);
    const storedChannel = user.channels[channelAlias];
    assert.ok(storedChannel, `Expected stored channel for alias "${channelAlias}".`);

    const page = testContext.activePage;
    const url = page.url();
    const match = url.match(/\/chat\/dir\/([^/?]+)/);
    assert.ok(match, `Expected URL to contain channel ID after creation. URL: ${url}`);

    storedChannel.id = match[1];
    storedChannel.url = page.url();
  }

  // The request the new-channel form sends, with the members added in the same call, for
  // scenarios that need a channel but do not test creating one. Members must be logged in
  // first so their ids are stored. Leaves the channel open, like the form does.
  @Step(
    'creating <visibility> channel <channelAlias> via API for user <userAlias> in project <projectAlias> with members <memberAliases>'
  )
  public async createChannelViaApi(
    visibility: string,
    channelAlias: string,
    userAlias: string,
    projectAlias: string,
    memberAliases: string
  ): Promise<void> {
    assert.ok(
      visibility === 'private' || visibility === 'public',
      `Channel visibility must be "private" or "public". Got: ${visibility}`
    );
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    assertValidProjectAlias(projectAlias);
    await this.ensureProjectExistsInFixture(projectAlias, userAlias);
    this.buildNetNewChannelFixture(userAlias, channelAlias);

    const user = getStoredUser(userAlias);
    const project = user.projects[projectAlias];
    assert.ok(project?.id, `Expected stored project "${projectAlias}" to have an id.`);
    const participants = memberAliases
      .split(',')
      .map((alias) => alias.trim())
      .filter(Boolean)
      .map((alias) => {
        assertValidUserAlias(alias);
        const member = getStoredUser(alias);
        assert.ok(member.id, `Log in "${alias}" before adding them to a channel.`);
        return member.id;
      });

    const channel = user.channels[channelAlias];
    const page = testContext.activePage;
    const response = await page.request.post(`${config.dashboard.baseUrl}/api/channels`, {
      data: {
        name: channel.name,
        scopeType: 'DEFAULT',
        type: 'DEFAULT',
        description: '',
        visibility: visibility.toUpperCase(),
        projectId: project.id,
        participants,
      },
      timeout: 60000,
    });
    assert.equal(
      response.ok(),
      true,
      `Expected channel creation to succeed, got ${response.status()}: ${await response.text()}`
    );
    const body = (await response.json()) as { id?: string };
    assert.ok(
      body.id,
      `Expected channel creation response to contain id, got ${JSON.stringify(body)}.`
    );

    channel.id = body.id;
    channel.url = `${config.dashboard.baseUrl}/${user.workspaceId}/chat/dir/${body.id}`;
    await page.goto(channel.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page
      .locator("[data-testid='message-input']")
      .first()
      .waitFor({ state: 'visible', timeout: 60000 });
  }

  @Step('clicking on stored channel <channelAlias> name for user <userAlias>')
  public async clickStoredChannelName(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);

    const user = getStoredUser(userAlias);
    const channel = user.channels[channelAlias];
    assert.ok(channel, `Expected stored channel "${channelAlias}" for user "${userAlias}".`);
    assert.ok(channel.name, `Expected stored channel "${channelAlias}" to have a name.`);

    const page = testContext.activePage;
    await page.getByText(channel.name, { exact: false }).first().click();

    // The first text match is not always the sidebar entry, and then the channel never opens.
    // When the channel's url is known, check the route and open it directly if the click missed.
    const { id, url } = channel;
    if (!id || !url) return;
    const opened = await page
      .waitForURL((current) => current.pathname.includes(`/chat/dir/${id}`), { timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) {
      await page.goto(url);
    }
  }

  // Channel info "About" tab must be open. Stores the new name so later steps check against it.
  @Step('renaming stored user <userAlias> channel <channelAlias> to a net-new name')
  public async renameStoredChannel(userAlias: string, channelAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    const channel = getStoredUser(userAlias).channels[channelAlias];
    assert.ok(channel?.name, `Expected stored channel "${channelAlias}" for user "${userAlias}".`);

    const newName = `${channel.name}-renamed`;
    const page = testContext.activePage;
    await page.locator("[data-testid='channel-rename-edit']").click();
    await page.locator("[data-testid='channel-rename-input']").fill(newName);
    await page.locator("[data-testid='channel-rename-save']").click();
    await page.locator("[data-testid='channel-rename-input']").waitFor({ state: 'hidden' });
    channel.name = newName;
  }

  // Channel info "About" tab must be open. Stores the description for the assertion step.
  @Step('setting a net-new description on stored user <userAlias> channel <channelAlias>')
  public async setStoredChannelDescription(userAlias: string, channelAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    const channel = getStoredUser(userAlias).channels[channelAlias];
    assert.ok(channel, `Expected stored channel "${channelAlias}" for user "${userAlias}".`);

    const description = `Channel description ${buildRandomSuffix()}`;
    const page = testContext.activePage;
    await page.locator("[data-testid='channel-description-edit']").click();
    await page.locator("[data-testid='channel-description-input']").fill(description);
    await page.locator("[data-testid='channel-description-save']").click();
    await page.locator("[data-testid='channel-description-input']").waitFor({ state: 'hidden' });
    channel.description = description;
  }

  // Opens channel info if needed. The member row's actions menu only shows on hover.
  @Step('removing stored user <userAlias> from the open channel')
  public async removeStoredUserFromOpenChannel(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    const userId = getStoredUser(userAlias).id;
    assert.ok(userId, `No stored id for user "${userAlias}"; log the user in first.`);

    const page = testContext.activePage;
    const membersTab = page.locator("[data-testid='channel-info-members-tab']");
    if (!(await membersTab.isVisible())) {
      await page.locator("[data-testid='channel-info-trigger']").click();
    }
    await membersTab.click();
    const row = page.locator(`[data-testid='channel-member-${userId}']`);
    await row.waitFor({ state: 'visible' });
    await row.hover();
    await page.locator(`[data-testid='channel-member-actions-${userId}']`).click();
    await page.locator("[data-testid='channel-member-remove']").click();
    await page.locator("[data-testid='confirm-remove-member']").click();
    await row.waitFor({ state: 'hidden' });
  }

  @Step('selecting stored project <projectAlias> for user <userAlias> in dropdown')
  public async selectStoredProjectInDropdown(
    projectAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidProjectAlias(projectAlias);
    assertValidUserAlias(userAlias);

    const user = getStoredUser(userAlias);
    const project = user.projects[projectAlias];
    assert.ok(project, `Expected stored project "${projectAlias}" for user "${userAlias}".`);
    assert.ok(project.name, `Expected stored project "${projectAlias}" to have a name.`);

    const page = testContext.activePage;
    const listbox = page.locator('[role="listbox"]').first();
    await listbox.waitFor({ state: 'visible' });

    // The form auto-selects the first project, and clicking an already
    // selected option toggles it off. If the target project is already shown
    // on the trigger, close the dropdown instead of re-clicking the option.
    const triggerLabel =
      (await page.locator("[data-testid='project-select-trigger']").first().textContent()) ?? '';
    if (triggerLabel.includes(project.name)) {
      await page.keyboard.press('Escape');
      await listbox.waitFor({ state: 'hidden' });
      return;
    }

    await listbox.getByText(project.name, { exact: false }).first().click();
  }
}
