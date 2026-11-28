import { test, expect } from "@playwright/test";
import { browserSessionCookie, DEFAULT_PASSWORD, seedUserWithData } from "./support/api";

test("expense create, edit and delete reconcile to its account and transaction row", async ({ page }) => {
  const { email } = await seedUserWithData();
  await page.context().addCookies([await browserSessionCookie(email, DEFAULT_PASSWORD)]);
  await page.goto("/");
  const accountId = await page.evaluate(async () => {
    const response = await fetch("/api/accounts", {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Reconciliation", initialBalance: 1000 }),
    });
    return (await response.json())._id as string;
  });
  const balance = async () => page.evaluate(async (id) => {
    const accounts = await (await fetch("/api/accounts", { credentials: "include" })).json();
    return accounts.find((a: { _id: string }) => a._id === id).balance as number;
  }, accountId);

  await page.goto("/transactions");
  await page.getByRole("banner").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("menuitem", { name: "Expense", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Reconciliation", exact: true }).click();
  for (const digit of ["2", "5"]) await sheet.getByRole("button", { name: digit, exact: true }).click();
  await sheet.getByRole("button", { name: "=", exact: true }).click();
  await sheet.getByText("Groceries", { exact: true }).click();
  await sheet.locator("#txn-note").fill("E2E reconciliation expense");
  await sheet.getByRole("button", { name: /Add transaction/i }).last().click();
  await expect(page.getByText("E2E reconciliation expense")).toBeVisible();
  expect(await balance()).toBe(975);

  await page.goto("/accounts");
  await expect(page.getByText("₹975", { exact: true })).toBeVisible();
  await page.goto("/transactions");
  await page.getByText("E2E reconciliation expense").click();
  const edit = page.getByRole("dialog");
  await edit.getByRole("button", { name: "Delete", exact: true }).first().click();
  await edit.getByRole("button", { name: "8", exact: true }).click();
  await edit.getByRole("button", { name: "=", exact: true }).click();
  await edit.getByRole("button", { name: /Save changes/i }).click();
  expect(await balance()).toBe(992);

  await expect(edit).toBeHidden();
  await page.getByText("E2E reconciliation expense").click();
  await page.getByRole("button", { name: /^Delete$/i }).last().click();
  await page.getByRole("dialog", { name: "Delete transaction?" }).getByRole("button", { name: "Delete", exact: true }).click();
  expect(await balance()).toBe(1000);

  // Income raises the selected account and is visible in the same transaction ledger.
  await page.getByRole("banner").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("menuitem", { name: "Income", exact: true }).click();
  const incomeSheet = page.getByRole("dialog");
  await incomeSheet.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Reconciliation", exact: true }).click();
  await incomeSheet.getByRole("button", { name: "Delete", exact: true }).first().click();
  for (const digit of ["4", "0"]) await incomeSheet.getByRole("button", { name: digit, exact: true }).click();
  await incomeSheet.getByRole("button", { name: "=", exact: true }).click();
  await incomeSheet.getByRole("button", { name: "New", exact: true }).click();
  const categoryDialog = page.getByRole("dialog");
  await categoryDialog.locator("#cat-name").fill("E2E Income");
  await categoryDialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(incomeSheet.getByText("E2E Income", { exact: true })).toBeVisible();
  await incomeSheet.locator("#txn-note").fill("E2E reconciliation income");
  await incomeSheet.getByRole("button", { name: /Add transaction/i }).last().click();
  await expect(page.getByText("E2E reconciliation income")).toBeVisible();
  expect(await balance()).toBe(1040);

  // Transfer debits one account and credits another, without changing net cash.
  await page.getByRole("banner").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("menuitem", { name: "Transfer", exact: true }).click();
  const transferSheet = page.getByRole("dialog");
  await transferSheet.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Reconciliation", exact: true }).click();
  await transferSheet.getByRole("combobox").nth(1).click();
  await page.getByRole("option", { name: "Savings", exact: true }).click();
  await transferSheet.getByRole("button", { name: "Delete", exact: true }).first().click();
  for (const digit of ["1", "5"]) await transferSheet.getByRole("button", { name: digit, exact: true }).click();
  await transferSheet.getByRole("button", { name: "=", exact: true }).click();
  await transferSheet.locator("#txn-note").fill("E2E reconciliation transfer");
  await transferSheet.getByRole("button", { name: /Add transaction/i }).last().click();
  await expect(page.getByRole("button", { name: /Transfer Reconciliation Savings/ })).toBeVisible();
  const finalBalances = await page.evaluate(async (id) => {
    const accounts = await (await fetch("/api/accounts", { credentials: "include" })).json();
    return {
      source: accounts.find((a: { _id: string }) => a._id === id).balance as number,
      destination: accounts.find((a: { name: string }) => a.name === "Savings").balance as number,
    };
  }, accountId);
  expect(finalBalances.source).toBe(1025);
  expect(finalBalances.destination).toBe(125015);
});
