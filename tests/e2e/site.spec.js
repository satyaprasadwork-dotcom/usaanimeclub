import { expect, test } from "@playwright/test";

const mockChatClient = `(() => {
  const userId = "00000000-0000-4000-8000-000000000001";
  const room = {
    id: "global",
    slug: "global",
    name: "Global Chat",
    description: "A test room",
    topic: "Anime",
    visibility: "public",
    is_main: true,
  };
  const message = {
    id: "fixture-message",
    room_id: "global",
    user_id: "fixture-user",
    display_name: "Anime Fan",
    body: "Good episode",
    is_spoiler: false,
    media_path: null,
    media_kind: null,
    reactions: {},
    reply_to: null,
    created_at: new Date().toISOString(),
  };

  window.__uacE2E = { calls: [] };
  class Query {
    constructor(table) { this.table = table; }
    select() { return this; }
    eq() { return this; }
    gte() { return this; }
    lt() { return this; }
    order() { return this; }
    limit() { return this; }
    async exec() {
      if (this.table === "profiles") return { data: { display_name: "E2E Guest" }, error: null };
      if (this.table === "room_members") return { data: [], error: null };
      if (this.table === "rooms") return { data: [room], error: null };
      if (this.table === "messages") return { data: [message], error: null };
      return { data: [], error: null };
    }
    maybeSingle() { return this.exec(); }
    then(resolve, reject) { return this.exec().then(resolve, reject); }
  }

  const channels = () => ({
    on() { return this; },
    subscribe(callback) { callback?.("SUBSCRIBED"); return this; },
    presenceState() { return { e2e: [{ user_id: userId }] }; },
    async track() {},
    close() {},
  });
  const client = {
    auth: {
      async getSession() { return { data: { session: { user: { id: userId }, access_token: "e2e-token" } }, error: null }; },
      clearSession() {},
    },
    from(table) { return new Query(table); },
    async rpc(name, args) {
      window.__uacE2E.calls.push({ name, args });
      return { data: true, error: null };
    },
    realtime: { async setAuth() {} },
    channel: channels,
    async removeChannel(channel) { channel?.close(); return "ok"; },
  };
  window.USAAChat = { async createClient() { return client; } };
})();`;

async function openApp(page) {
  await page.route("**/aws-chat-client.js*", route => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: mockChatClient,
  }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Global Chat" })).toBeVisible();
  await expect(page.getByText("Good episode", { exact: true })).toBeVisible();
}

test("private group empty state explains how to join", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: /Group Chats/ }).click();
  await page.getByRole("button", { name: "Private", exact: true }).click();

  await expect(page.getByText("No private groups yet.", { exact: true })).toBeVisible();
  await expect(page.getByText("Private groups are invite-only. Join with a link or ID.", { exact: true })).toBeVisible();
  await expect(page.getByText("Private groups are invite-only. Join with a valid invite link or code.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Public", exact: true }).click();
  await expect(page.getByText("Public groups can be joined by anyone.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "All groups", exact: true }).click();
  await expect(page.getByText("Public groups can be joined by anyone, and private groups require an invite.", { exact: true })).toBeVisible();
});

test("reporting asks before creating a community report", async ({ page }) => {
  await openApp(page);
  const reportButton = page.getByRole("button", { name: "Report message" });

  const cancelDialog = page.waitForEvent("dialog");
  const cancelClick = reportButton.click();
  const firstDialog = await cancelDialog;
  expect(firstDialog.message()).toContain("Report this message to moderators?");
  await firstDialog.dismiss();
  await cancelClick;
  expect(await page.evaluate(() => window.__uacE2E.calls.filter(call => call.name === "report_message").length)).toBe(0);

  const acceptDialog = page.waitForEvent("dialog");
  const acceptClick = reportButton.click();
  const secondDialog = await acceptDialog;
  await secondDialog.accept();
  await acceptClick;
  await expect(page.getByText("Thanks — your report was submitted.", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__uacE2E.calls.filter(call => call.name === "report_message").length)).toBe(1);
});
