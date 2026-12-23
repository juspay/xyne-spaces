import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect } from '@playwright/test';
import { Step } from 'gauge-ts';
import { config } from '@/config';
import { buildRandomSuffix, getStoredUser } from '@/fixtures/fixture-helpers';
import { type StoredCanvas, testContext } from '@/tests/shared/runtime/test-context';
import {
  assertValidCanvasAlias,
  assertValidChannelAlias,
  assertValidDmAlias,
  assertValidUserAlias,
} from '@/tests/shared/support/literal-validation';

const canvasRoles = ['OWNER', 'EDITOR', 'VIEWER'] as const;
const canvasViews = ['channel tab', 'new window', 'side panel'] as const;

function buildCanvasTitle(): string {
  return `Canvas ${buildRandomSuffix()}`;
}

function storeCanvas(
  userAlias: string,
  canvasAlias: string,
  id: string,
  title: string,
  channelId: string | undefined
): void {
  const user = getStoredUser(userAlias);
  user.canvases = {
    ...user.canvases,
    [canvasAlias]: {
      alias: canvasAlias,
      id,
      title,
      url: `${config.dashboard.baseUrl}/${user.workspaceId}/chat/canvas/${id}`,
      ...(channelId && { channelId }),
    },
  };
}

function getStoredCanvas(userAlias: string, canvasAlias: string): StoredCanvas {
  const canvas = getStoredUser(userAlias).canvases?.[canvasAlias];
  assert.ok(canvas, `Expected stored canvas "${canvasAlias}" for user "${userAlias}".`);
  return canvas;
}

// The request the canvas tab's "+ Canvas" button sends. In a channel or DM the backend
// also gives that conversation's members view access; without one the canvas is private
// to its creator until shared.
async function createCanvasViaApi(
  canvasAlias: string,
  userAlias: string,
  conversationId: string | undefined
): Promise<void> {
  const id = randomUUID();
  const title = buildCanvasTitle();
  const response = await testContext.activePage.request.post(
    `${config.dashboard.baseUrl}/api/canvas/open`,
    {
      data: {
        docId: id,
        createCanvas: true,
        title,
        ...(conversationId && { channelId: conversationId }),
      },
      timeout: 60000,
    }
  );
  assert.equal(
    response.ok(),
    true,
    `Expected canvas creation to succeed, got ${response.status()}: ${await response.text()}`
  );
  storeCanvas(userAlias, canvasAlias, id, title, conversationId);
}

export default class CanvasSteps {
  // ===========================================
  // SETUP
  // ===========================================

  @Step('creating canvas <canvasAlias> via API for user <userAlias>')
  public async createStandaloneCanvas(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    await createCanvasViaApi(canvasAlias, userAlias, undefined);
  }

  @Step('creating canvas <canvasAlias> via API for user <userAlias> in channel <channelAlias>')
  public async createChannelCanvas(
    canvasAlias: string,
    userAlias: string,
    channelAlias: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    assertValidChannelAlias(channelAlias);
    const channel = getStoredUser(userAlias).channels[channelAlias];
    assert.ok(
      channel?.id,
      `Expected stored channel "${channelAlias}" with an id for "${userAlias}".`
    );
    await createCanvasViaApi(canvasAlias, userAlias, channel.id);
  }

  @Step('creating canvas <canvasAlias> via API for user <userAlias> in dm <dmAlias>')
  public async createDmCanvas(
    canvasAlias: string,
    userAlias: string,
    dmAlias: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    assertValidDmAlias(dmAlias);
    const dm = getStoredUser(userAlias).dms[dmAlias];
    assert.ok(dm?.id, `Expected stored DM "${dmAlias}" with an id for "${userAlias}".`);
    await createCanvasViaApi(canvasAlias, userAlias, dm.id);
  }

  // Enough canvases to fill more than one page of a list. They are stored as
  // canvas-bulk-1 (oldest) to canvas-bulk-<count> (newest).
  @Step('creating <count> canvases via API for user <userAlias>')
  public async createManyCanvases(count: string, userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    const total = Number.parseInt(count, 10);
    assert.ok(total > 0 && total <= 100, `Canvas count must be 1 to 100. Got: ${count}`);
    for (let index = 1; index <= total; index++) {
      await createCanvasViaApi(`canvas-bulk-${index}`, userAlias, undefined);
    }
  }

  // Runs as the active browser's user, who must be able to share the canvas. The
  // participant must be logged in first so their id is stored.
  @Step(
    'sharing canvas <canvasAlias> of user <userAlias> with user <participantAlias> as <canvasRole>'
  )
  public async shareCanvasWithUser(
    canvasAlias: string,
    userAlias: string,
    participantAlias: string,
    canvasRole: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    assertValidUserAlias(participantAlias);
    assert.ok(
      (canvasRoles as readonly string[]).includes(canvasRole),
      `Canvas role must be one of ${canvasRoles.join(', ')}. Got: ${canvasRole}`
    );
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    const participant = getStoredUser(participantAlias);
    assert.ok(participant.id, `Log in "${participantAlias}" before sharing a canvas with them.`);

    const response = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/zero/push-fallback`,
      {
        data: {
          name: 'canvas.addParticipants',
          args: {
            canvasId: canvas.id,
            userIds: [participant.id],
            role: canvasRole,
            participantIds: { [participant.id]: randomUUID() },
            timestamp: Date.now(),
          },
        },
        timeout: 60000,
      }
    );
    const body = (await response.json()) as { success?: boolean; message?: string };
    assert.equal(body.success, true, `Expected sharing to succeed, got ${JSON.stringify(body)}.`);
  }

  // A canvas made through the UI: its id comes from the url, and it gets a unique title to
  // type into the title input.
  @Step('storing the open canvas as <canvasAlias> for user <userAlias>')
  public async storeOpenCanvas(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const url = new URL(testContext.activePage.url());
    const id = url.searchParams.get('canvasId') ?? url.pathname.match(/\/canvas\/([^/]+)/)?.[1];
    assert.ok(id, `Expected an open canvas in the url, got ${url.href}.`);
    storeCanvas(userAlias, canvasAlias, id, buildCanvasTitle(), undefined);
  }

  @Step('generating a new title for canvas <canvasAlias> of user <userAlias>')
  public async generateNewCanvasTitle(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    getStoredCanvas(userAlias, canvasAlias).title = buildCanvasTitle();
  }

  // ===========================================
  // ACTION
  // ===========================================

  // `channel tab` is the channel's canvas tab with the canvas open, `new window` the pop-out route, and
  // `side panel` the canvas opened beside its channel's messages.
  @Step('opening canvas <canvasAlias> of user <userAlias> as <canvasView>')
  public async openCanvasAs(
    canvasAlias: string,
    userAlias: string,
    canvasView: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    assert.ok(
      (canvasViews as readonly string[]).includes(canvasView),
      `Canvas view must be one of ${canvasViews.join(', ')}. Got: ${canvasView}`
    );
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    const { workspaceId } = getStoredUser(userAlias);
    const base = config.dashboard.baseUrl;
    if (canvasView !== 'new window') {
      assert.ok(canvas.channelId, `Canvas "${canvasAlias}" was not created in a channel.`);
    }
    const url =
      canvasView === 'new window'
        ? `${base}/newWindow/chat/canvas/${canvas.id}`
        : canvasView === 'channel tab'
          ? `${base}/${workspaceId}/chat/dir/${canvas.channelId}?tab=canvas&canvasId=${canvas.id}`
          : `${base}/${workspaceId}/chat/dir/${canvas.channelId}#canvas=${canvas.id}`;
    await testContext.activePage.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  }

  @Step('opening a canvas that does not exist for user <userAlias>')
  public async openMissingCanvas(userAlias: string): Promise<void> {
    assertValidUserAlias(userAlias);
    const { workspaceId } = getStoredUser(userAlias);
    await testContext.activePage.goto(
      `${config.dashboard.baseUrl}/${workspaceId}/chat/canvas/${randomUUID()}`,
      { waitUntil: 'domcontentloaded', timeout: 60000 }
    );
  }

  // The create request as the active browser's user, in a channel stored for another user;
  // the response is kept for `verifying response status is ...`.
  @Step('requesting a new canvas in channel <channelAlias> of user <userAlias>')
  public async requestCanvasInChannel(channelAlias: string, userAlias: string): Promise<void> {
    assertValidChannelAlias(channelAlias);
    assertValidUserAlias(userAlias);
    const channel = getStoredUser(userAlias).channels[channelAlias];
    assert.ok(
      channel?.id,
      `Expected stored channel "${channelAlias}" with an id for "${userAlias}".`
    );
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/canvas/open`,
      { data: { docId: randomUUID(), createCanvas: true, channelId: channel.id }, timeout: 60000 }
    );
  }

  @Step('opening canvas <canvasAlias> of user <userAlias>')
  public async openCanvas(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    await testContext.activePage.goto(canvas.url, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
  }

  // The session request the editor makes on open, as the active browser's user; the
  // response is kept for `verifying response status is ...`.
  @Step('requesting a session for canvas <canvasAlias> of user <userAlias>')
  public async requestCanvasSession(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/canvas/open`,
      { data: { docId: canvas.id }, timeout: 60000 }
    );
  }

  // REST calls as the active browser's user; each keeps its response for
  // `verifying response status is ...`.
  @Step('requesting the markdown of canvas <canvasAlias> of user <userAlias>')
  public async requestCanvasMarkdown(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    testContext.lastResponse = await testContext.activePage.request.get(
      `${config.dashboard.baseUrl}/api/canvas/${canvas.id}/markdown`,
      { timeout: 60000 }
    );
  }

  @Step('updating the markdown of canvas <canvasAlias> of user <userAlias> to <markdown>')
  public async updateCanvasMarkdown(
    canvasAlias: string,
    userAlias: string,
    markdown: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    testContext.lastResponse = await testContext.activePage.request.patch(
      `${config.dashboard.baseUrl}/api/canvas/${canvas.id}/markdown`,
      { data: { markdown }, timeout: 60000 }
    );
  }

  @Step('adding label <labelName> to canvas <canvasAlias> of user <userAlias> through the API')
  public async addCanvasLabelViaApi(
    labelName: string,
    canvasAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/canvas/${canvas.id}/labels`,
      { data: { names: [labelName] }, timeout: 60000 }
    );
  }

  @Step(
    'uploading fixture file <fileName> to canvas <canvasAlias> of user <userAlias> through the API'
  )
  public async uploadCanvasFileViaApi(
    fileName: string,
    canvasAlias: string,
    userAlias: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const canvas = getStoredCanvas(userAlias, canvasAlias);
    const filePath = path.resolve(__dirname, '../../../fixtures/files', fileName);
    assert.ok(fs.existsSync(filePath), `Fixture file "${fileName}" not found at ${filePath}.`);
    testContext.lastResponse = await testContext.activePage.request.post(
      `${config.dashboard.baseUrl}/api/canvas/upload`,
      {
        multipart: {
          file: {
            name: fileName,
            mimeType: 'application/octet-stream',
            buffer: fs.readFileSync(filePath),
          },
          canvasId: canvas.id,
        },
        timeout: 60000,
      }
    );
  }

  // Unique text for a scenario's own canvas, e.g. to select and turn into a ticket.
  @Step('typing the title of canvas <canvasAlias> of user <userAlias> key by key in <selector>')
  public async typeCanvasTitle(
    canvasAlias: string,
    userAlias: string,
    selector: string
  ): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const { title } = getStoredCanvas(userAlias, canvasAlias);
    await testContext.activePage.locator(selector).first().pressSequentially(title);
  }

  @Step('clicking on "[data-testid=\'canvas-title-input\']"')
  public async clickCanvasTitleInput(): Promise<void> {
    await testContext.activePage.locator("[data-testid='canvas-title-input']").first().click();
  }

  @Step('clicking on "[data-testid=\'canvas-editor\']"')
  public async clickCanvasEditor(): Promise<void> {
    await testContext.activePage.locator("[data-testid='canvas-editor']").first().click();
  }

  @Step('clicking on "[data-testid=\'canvas-share-button\']"')
  public async clickCanvasShareButton(): Promise<void> {
    await testContext.activePage.locator("[data-testid='canvas-share-button']").first().click();
  }

  // ===========================================
  // ASSERTION
  // ===========================================

  @Step('verifying the title input shows the title of canvas <canvasAlias> of user <userAlias>')
  public async verifyCanvasTitleInput(canvasAlias: string, userAlias: string): Promise<void> {
    assertValidCanvasAlias(canvasAlias);
    assertValidUserAlias(userAlias);
    const { title } = getStoredCanvas(userAlias, canvasAlias);
    await expect(
      testContext.activePage.locator("[data-testid='canvas-title-input']").first()
    ).toHaveValue(title, { timeout: config.timeout });
  }

  @Step('verifying "[data-testid=\'canvas-copy-link-button\']" is visible')
  public async verifyCopyLinkButtonVisible(): Promise<void> {
    await testContext.activePage
      .locator("[data-testid='canvas-copy-link-button']")
      .first()
      .waitFor({ state: 'visible' });
  }
}
