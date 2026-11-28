import { test, expect } from "@playwright/test";
import { browserSessionCookie, DEFAULT_PASSWORD, seedUserWithData } from "./support/api";

async function openDataSettings(page: import("@playwright/test").Page) {
  const { email } = await seedUserWithData();
  await page.context().addCookies([await browserSessionCookie(email, DEFAULT_PASSWORD)]);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible({ timeout: 15_000 });
  await page.locator("section#data").scrollIntoViewIfNeeded();
}

test("review an upload, undo its whole batch, and restore it", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDataSettings(page);

  const csv = [
    "Date,Type,Amount,Currency,Account,Category,Note",
    "2026-11-27,expense,42,INR,Main,Groceries,Playwright import sample one",
    "2026-11-27,expense,58,INR,Main,Groceries,Playwright import sample two",
  ].join("\n");
  await page.locator("section#data input[type=file]").setInputFiles({
    name: "playwright-import-batch.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });

  const review = page.getByRole("dialog");
  await expect(review.getByRole("heading", { name: "Review and categorize" })).toBeVisible();
  await expect(review.getByText("playwright import sample one", { exact: true })).toBeVisible();
  await expect(review.getByText("2", { exact: true }).first()).toBeVisible();
  await review.getByRole("button", { name: "Import 2 transactions" }).click();

  const completed = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Import complete" }) });
  await expect(completed).toBeVisible();
  await completed.getByRole("button", { name: "Done" }).click();

  const batch = page.locator("section#data").getByText("playwright-import-batch.csv").locator("..").locator("..");
  await expect(batch.getByRole("button", { name: "Bulk delete 2 transactions" })).toBeVisible({ timeout: 10_000 });
  await batch.getByRole("button", { name: "Bulk delete 2 transactions" }).click();

  const confirm = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Bulk delete this upload?" }) });
  await expect(confirm.getByText(/2 transactions from playwright-import-batch\.csv will move to Recently Deleted/)).toBeVisible();
  await confirm.getByRole("button", { name: "Move upload to Recently Deleted" }).click();
  await expect(batch.getByRole("button", { name: "Restore 2" })).toBeVisible({ timeout: 10_000 });

  await batch.getByRole("button", { name: "Restore 2" }).click();
  await expect(page.getByText("Restored 2 transactions")).toBeVisible({ timeout: 10_000 });
  await expect(batch.getByRole("button", { name: "Bulk delete 2 transactions" })).toBeVisible();
});

test("HDFC statement CSV suggests categories from recognizable narration", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDataSettings(page);

  const csv = [
    "HDFC BANK Ltd.,Statement of accounts",
    "",
    "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
    "********,**********************************,,********,******************,******************,******************",
    "01/11/26,UPI-ZOMATO-PRIVATE-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,000000001,01/11/26,120,,9880",
    "02/11/26,UPI-ZOMATO LTD-PRIVATE-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,000000002,02/11/26,200,,9680",
    "03/11/26,UPI-SREEHAR CAFAE-PRIVATE-MERCHANT@AXIS-AXIS0001-PAYMENT FROM PHONE,000000003,03/11/26,180,,9500",
    "STATEMENT SUMMARY :-,,,,,,",
  ].join("\n");
  await page.locator("section#data input[type=file]").setInputFiles({
    name: "hdfc-preview.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });

  const review = page.getByRole("dialog");
  await expect(review.getByRole("heading", { name: "Review and categorize" })).toBeVisible();
  await expect(review.getByText("Food & Dining", { exact: true }).first()).toBeVisible();
  await expect(review.getByText("ZOMATO", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Cancel" }).click();
  await expect(review).toHaveCount(0);
});

test("remembers a category selected during import review for the next matching upload", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDataSettings(page);

  const upload = async (fileName: string, date: string) => {
    const csv = [
      "HDFC BANK Ltd.,Statement of accounts",
      "",
      "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      "********,**********************************,,********,******************,******************,******************",
      `${date},UPI-LOCAL COFFEE SHOP-MERCHANT@HDFC-HDFC0001-PAYMENT FROM PHONE,000000001,${date},250,,9750`,
      "STATEMENT SUMMARY :-,,,,,,",
    ].join("\n");
    await page.locator("section#data input[type=file]").setInputFiles({
      name: fileName,
      mimeType: "text/csv",
      buffer: Buffer.from(csv),
    });
    const review = page.getByRole("dialog");
    await expect(review.getByRole("heading", { name: "Review and categorize" })).toBeVisible();
    return review;
  };

  const first = await upload("hdfc-coffee-first.csv", "04/11/26");
  const merchantGroup = first.getByTestId("import-group-local-coffee-shop");
  await merchantGroup.getByRole("combobox").click();
  await page.getByRole("option", { name: "Food & Dining" }).click();
  await first.getByRole("button", { name: "Import 1 transaction" }).click();
  const completed = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Import complete" }) });
  await expect(completed.getByText("Saved 1 category rule for future imports")).toBeVisible();
  await completed.getByRole("button", { name: "Done" }).click();

  const second = await upload("hdfc-coffee-next.csv", "05/11/26");
  const rememberedGroup = second.getByTestId("import-group-local-coffee-shop");
  await expect(rememberedGroup.getByText("Remembered", { exact: true })).toBeVisible();
  await expect(rememberedGroup.getByText("Food & Dining", { exact: true })).toBeVisible();
});
