import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { browserSessionCookie, DEFAULT_PASSWORD, seedUserWithData } from "./support/api";

/**
 * The Settings page after it stopped being one long scroll.
 *
 * Ten cards became five sections with a rail beside them; the password, the PIN,
 * the authenticator app and the Net Worth passcode became one card instead of
 * three; and the things that only looked interactive — the stat tiles, the
 * region readout — either became interactive or went away.
 */

async function openSettings(page: import("@playwright/test").Page) {
  const { email } = await seedUserWithData();
  await page.context().addCookies([await browserSessionCookie(email, DEFAULT_PASSWORD)]);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible({
    timeout: 15_000,
  });
  return email;
}

test("the rail reaches every section, and follows the page", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  const rail = page.getByRole("navigation", { name: /Settings sections/i }).last();
  for (const name of ["Account", "Preferences", "Security", "People & groups", "Data"]) {
    await expect(rail.getByRole("link", { name })).toBeVisible();
  }

  // Jumping lands on the section and the rail says so — the whole point of it.
  await rail.getByRole("link", { name: "Security" }).click();
  await expect(page.getByRole("heading", { name: "Security", level: 2 })).toBeInViewport();
  await expect(rail.getByRole("link", { name: "Security" })).toHaveAttribute(
    "aria-current",
    "true"
  );
  await expect(rail.getByRole("link", { name: "Account" })).not.toHaveAttribute(
    "aria-current",
    "true"
  );

  // And the rail stays put while the page moves past it. The sticky element is
  // the list inside the nav, so measure that rather than its wrapper.
  const list = rail.locator("ul");
  const before = await list.boundingBox();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(400);
  const after = await list.boundingBox();
  expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(4);
  await expect(rail.getByRole("link", { name: "Account" })).toBeInViewport();
});

test("IDFC workbook layout shows exact reconciliation and groups the counterparty", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await page.getByRole("link", { name: "Data" }).last().click();
  const fileInput = page.locator('input[type="file"]').last();
  await fileInput.setInputFiles({
    name: "IDFC-statement.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: readFileSync(new URL("./fixtures/idfc-statement-layout.xlsx", import.meta.url)),
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Statement verified")).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText(/IDFC source: 2 transactions/)).toBeVisible();
  await expect(dialog.getByText(/Ready to import: 2/)).toBeVisible();
  await expect(dialog.getByText("GDM HOSP", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Health", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Import 2/ })).toBeEnabled();
});

test("legacy HDFC .xls converts to the app CSV header and can be downloaded", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await page.locator("section#data").scrollIntoViewIfNeeded();
  await page.locator("section#data input[type=file]").setInputFiles({
    name: "hdfc-statement.xls",
    mimeType: "application/vnd.ms-excel",
    buffer: readFileSync(new URL("./fixtures/hdfc-statement-layout.xls", import.meta.url)),
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Statement verified")).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText(/HDFC source: 2 transactions/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Download converted CSV" })).toBeEnabled();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Download converted CSV" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("hdfc-converted.csv");
  const csv = readFileSync((await download.path())!, "utf8").replace(/^\uFEFF/, "");
  expect(csv.split(/\r?\n/)[0]).toBe("Date,Type,Amount,Currency,Account,To Account,Category,Payee,Note,Tags");
  expect(csv).toContain("2026-11-10,expense,250,INR,HDFC Bank,,Food & Dining,,UPI-ZOMATO");
  expect(csv).toContain("2026-11-11,expense,150,INR,HDFC Bank,,Health,,UPI-GDM HOSP");
});

test("import review keeps submit actions visible with a long transaction list", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await page.locator("section#data").scrollIntoViewIfNeeded();
  const lines = ["Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
  for (let index = 0; index < 36; index += 1) {
    const amount = 701 + index;
    const day = index % 2 === 0 ? "26" : "27";
    lines.push(`${day}/11/26,UPI-LOCAL MERCHANT ${index % 6 + 1}-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,${index + 1},${day}/11/26,${amount},,${100000 - amount}`);
  }
  lines.push("STATEMENT SUMMARY :-,,,,,,");
  await page.locator("section#data input[type=file]").setInputFiles({
    name: "hdfc-long-review.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(lines.join("\n")),
  });

  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: "Import 36 transactions" });
  await expect(submit).toBeEnabled();
  const repeatedGroup = dialog.getByTestId("import-group-local-merchant-1");
  const accordion = repeatedGroup.locator("details");
  await expect(accordion.locator("summary")).toHaveText("Show all 6 transactions");
  await accordion.locator("summary").click();
  await expect(accordion.getByText("Time not provided by statement").first()).toBeVisible();
  await expect(accordion.getByText(/26 Nov 2026/).first()).toBeVisible();
  await expect(accordion.getByText(/₹701/).first()).toBeVisible();
  const scrollable = dialog.locator("div.overflow-y-auto").first();
  await scrollable.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await expect(submit).toBeInViewport();
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("statement review omits a transaction already posted by a recurring rule", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);
  await page.locator("section#data").scrollIntoViewIfNeeded();

  const bankAccount = await page.request.post("/api/accounts", { data: { name: "HDFC Bank" } });
  expect(bankAccount.ok()).toBeTruthy();
  const account = await bankAccount.json();
  const localDate = await page.evaluate(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return {
      iso: date.toISOString(),
      text: `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getFullYear()).slice(-2)}`,
    };
  });
  const ruleResponse = await page.request.post("/api/recurring", {
    data: {
      type: "expense",
      amount: 123.45,
      account: account._id,
      frequency: "monthly",
      startDate: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      note: "Recurring statement duplicate",
    },
  });
  expect(ruleResponse.ok()).toBeTruthy();
  const rule = await ruleResponse.json();
  const posted = await page.request.post(`/api/recurring/${rule._id}/post-one`, { data: { date: localDate.iso } });
  expect(posted.ok()).toBeTruthy();

  const csv = [
    "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
    `${localDate.text},UPI-RENT-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,000001,${localDate.text},123.45,,1000`,
    `${localDate.text},UPI-LOCAL SHOP-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,000002,${localDate.text},80.00,,920`,
    "STATEMENT SUMMARY :-,,,,,,",
  ].join("\n");
  await page.locator("section#data input[type=file]").setInputFiles({
    name: "hdfc-recurring-check.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Statement verified")).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText(/HDFC source: 2 transactions/)).toBeVisible();
  await expect(dialog.getByText(/Ready to import: 1/)).toBeVisible();
  await expect(dialog.getByText(/Already recorded: 1/)).toBeVisible();
  const importButton = dialog.getByRole("button", { name: "Import 1 transaction" });
  await expect(importButton).toBeEnabled();
  await importButton.click();
  const completed = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Import complete" }) });
  await expect(completed.getByText("1 recurring duplicate omitted; it was already recorded.")).toBeVisible();
});

test("every lock lives in one card, not three", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  const section = page.locator("section#security");
  // One card. A password, a PIN, an authenticator app and the Net Worth passcode
  // are one concern; they were three cards only because two lived in other files.
  await expect(section.locator("div.rounded-xl.border").first()).toBeVisible();
  for (const row of [
    "Password",
    "PIN lock",
    "Authenticator app",
    "Hide Net Worth behind a passcode",
  ]) {
    await expect(section.getByText(row, { exact: true })).toBeVisible();
  }
  // The old standalone headings are gone from the page entirely.
  await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Net Worth lock" })).toHaveCount(0);
});

test("the stat tiles go where they say", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  // They sat in a card looking like buttons and did nothing when pressed.
  const account = page.locator("section#account");
  await expect(account.getByRole("link", { name: /Accounts/ })).toHaveAttribute(
    "href",
    "/accounts"
  );
  await account.getByRole("link", { name: /Categories/ }).click();
  await expect(page).toHaveURL(/\/categories$/);
});

test("the number format setting actually changes the numbers", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  // The setting existed in the model and reached formatMoney all along; it just
  // had no control, so a lakh could never be written any other way.
  await page.locator("section#preferences").getByText("Indian · ₹6,62,584").click();
  await page.getByRole("option", { name: /International/ }).click();
  await expect(page.getByText("Number format updated")).toBeVisible({ timeout: 10_000 });

  // The seeded Savings account holds 1,25,000 — or 125,000, which is the point.
  await page.goto("/accounts");
  await expect(page.getByText("₹125,000").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("₹1,25,000")).toHaveCount(0);
});

test("base currency change normalizes manual rates and lets the user edit them", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("combobox").filter({ has: page.getByText(/INR.*Indian Rupee/i) }).click();
  await page.getByRole("option", { name: /USD.*US Dollar/i }).click();
  const inrRate = page.getByRole("spinbutton", { name: "INR rate in USD" });
  await expect(inrRate).toHaveValue(/0\.0120/);
  await inrRate.fill("0.02");
  await page.getByRole("button", { name: "Save exchange rates" }).click();
  await expect(page.getByText("Exchange rates saved")).toBeVisible();
  await expect(inrRate).toHaveValue("0.02");
  await expect(page.getByRole("spinbutton", { name: "USD rate in USD" })).toHaveValue("1");
});

test("you can sign out from the page people look on", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSettings(page);

  // It was only ever in the sidebar menu, which on a phone is behind "More".
  await page.locator("section#account").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
});

test("a phone gets the sections as a strip, and the identity stays readable", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(page);

  const strip = page.getByRole("navigation", { name: /Settings sections/i }).first();
  await expect(strip.getByRole("link", { name: "Account" })).toBeVisible();

  // The email used to be crushed to "e2e.mtn5w6…" by the button beside it.
  const email = page.locator("section#account").getByText(/@test\.coincompass\.local/).first();
  await expect(email).toBeVisible();
  const box = await email.boundingBox();
  expect(box!.width).toBeGreaterThan(180);

  const doc = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(doc).toBeLessThanOrEqual(1);
});

test("the danger zone is last, explains itself, and can't be clicked through", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await openSettings(page);

  const rail = page.getByRole("navigation", { name: /Settings sections/i }).last();
  await rail.getByRole("link", { name: "Danger zone" }).click();
  // A click is a statement of intent — the last section is too short to reach
  // the scroll-spy band on its own, so the rail must take the click's word.
  await expect(rail.getByRole("link", { name: "Danger zone" })).toHaveAttribute(
    "aria-current",
    "true"
  );

  await page.getByRole("button", { name: "Delete account" }).click();
  const dialog = page.getByRole("dialog");

  // It says what goes before it asks for anything, and offers the export while
  // there is still something to export.
  await expect(dialog.getByText(/None of it can be brought back/)).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Export CSV/ })).toHaveAttribute(
    "href",
    "/api/export/csv"
  );

  const confirm = dialog.getByRole("button", { name: "Delete everything" });
  await expect(confirm).toBeDisabled();

  // The wrong email keeps it dead, and says why.
  await dialog.locator("#del-email").fill("someone.else@example.com");
  await dialog.locator("#del-password").fill(DEFAULT_PASSWORD);
  await expect(dialog.getByText(/isn't the email on this account/)).toBeVisible();
  await expect(confirm).toBeDisabled();

  // The right email without a password keeps it dead too.
  await dialog.locator("#del-email").fill(email);
  await dialog.locator("#del-password").fill("");
  await expect(confirm).toBeDisabled();
});

test("deleting really does end the account", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const email = await openSettings(page);

  await page.getByRole("link", { name: "Danger zone" }).last().click();
  await page.getByRole("button", { name: "Delete account" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#del-email").fill(email);
  await dialog.locator("#del-password").fill(DEFAULT_PASSWORD);
  await dialog.getByRole("button", { name: "Delete everything" }).click();

  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
  // And the credentials no longer open anything.
  await page.locator("#email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(DEFAULT_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText(/Invalid email or password|incorrect/i).first()).toBeVisible({
    timeout: 15_000,
  });
});
