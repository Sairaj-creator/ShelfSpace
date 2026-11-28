import { test, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Exercises the Layer 8-13 screens: inventory & transfers, suppliers & purchase orders,
// reports/forecast, and integrations (API keys + webhooks).
test.describe('Operations modules', () => {
  const email = `modules-${Date.now()}@test.com`;

  test.afterAll(async () => {
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      await prisma.purchaseOrderItem.deleteMany({ where: { purchase_order: { org_id: user.org_id } } });
      await prisma.orderItem.deleteMany({ where: { order: { org_id: user.org_id } } });
      await prisma.organization.delete({ where: { id: user.org_id } });
    }
    await prisma.$disconnect();
  });

  test('inventory, purchasing, reports and integrations work end to end', async ({ page }) => {
    // Sign up, verify directly in the DB, log in
    await page.goto('/signup');
    await page.fill('input[type="text"]', 'Modules Org');
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', 'password123');
    await page.click('button[type="submit"]');
    await expect(page.locator('.alert-success')).toContainText('Signup successful');
    await prisma.user.update({ where: { email }, data: { email_verified: true } });

    await page.goto('/login');
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', 'password123');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL(/.*dashboard/);

    // A product to work with
    await page.goto('/products');
    await page.click('text=Add Product');
    await page.fill('.input-group:has(label:text-is("Name")) input', 'Module Widget');
    await page.fill('.input-group:has(label:text-is("SKU")) input', 'MOD-1');
    await page.fill('.input-group:has(label:text-is("Price")) input', '12.50');
    await page.fill('.input-group:has(label:text-is("Initial Stock")) input', '20');
    await page.click('text=Save Product');
    await expect(page.locator('td', { hasText: 'Module Widget' })).toBeVisible();

    // --- Inventory: add a second location, then transfer stock to it
    await page.goto('/inventory');
    await expect(page.locator('h2')).toContainText('Inventory');
    await page.fill('.input-group:has(label:text-is("Name")) input', 'Overflow Warehouse');
    await page.click('text=Add location');
    await expect(page.locator('td', { hasText: 'Overflow Warehouse' })).toBeVisible();

    const transferCard = page.locator('.card', { has: page.locator('h3', { hasText: 'Transfer between locations' }) });
    await transferCard.locator('select').nth(0).selectOption({ label: 'Module Widget (MOD-1)' });
    await transferCard.locator('select').nth(1).selectOption({ label: 'Main Warehouse' });
    await transferCard.locator('select').nth(2).selectOption({ label: 'Overflow Warehouse' });
    await transferCard.locator('input[type="number"]').fill('5');
    await transferCard.locator('button', { hasText: 'Start transfer' }).click();
    await expect(page.locator('.stamp-warning', { hasText: 'IN TRANSIT' })).toBeVisible();
    await page.click('button:text-is("Receive")');
    await expect(page.locator('td', { hasText: 'COMPLETED' })).toBeVisible();

    // --- Purchasing: supplier -> draft PO -> send -> receive
    await page.goto('/purchasing');
    await page.fill('.input-group:has(label:text-is("Name")) input', 'Acme Supply');
    await page.click('text=Add supplier');
    await expect(page.locator('td', { hasText: 'Acme Supply' })).toBeVisible();

    const poCard = page.locator('.card', { has: page.locator('h3', { hasText: 'New purchase order' }) });
    await poCard.locator('select').nth(0).selectOption({ label: 'Acme Supply' });
    await poCard.locator('select').nth(1).selectOption({ label: 'Module Widget (MOD-1)' });
    await poCard.locator('select').nth(2).selectOption({ label: 'Main Warehouse' });
    await poCard.locator('input[type="number"]').nth(0).fill('10');
    await poCard.locator('button', { hasText: 'Create draft PO' }).click();
    await expect(page.locator('td', { hasText: 'DRAFT' })).toBeVisible();
    await page.click('button:text-is("Send")');
    await expect(page.locator('td', { hasText: 'SENT' })).toBeVisible();
    await page.click('button:text-is("Receive all outstanding")');
    await expect(page.locator('td', { hasText: 'RECEIVED' })).toBeVisible();

    // --- Reports: renders the P&L cards and the forecast table
    await page.goto('/reports');
    await expect(page.locator('h2')).toContainText('Reports');
    await expect(page.locator('text=Estimated margin')).toBeVisible();
    await expect(page.locator('td', { hasText: 'Module Widget' })).toBeVisible();

    // --- Integrations: API key is shown once, webhook secret is shown once
    await page.goto('/integrations');
    await page.fill('input[placeholder="e.g. Accounting sync"]', 'E2E key');
    await page.click('text=Create key');
    await expect(page.locator('.alert-success', { hasText: 'will not be shown again' })).toContainText('ss_live_');
    await expect(page.locator('td', { hasText: 'E2E key' })).toBeVisible();

    await page.fill('input[type="url"]', 'https://example.com/shelfspace-hook');
    await page.click('text=Add webhook');
    await expect(page.locator('.alert-success', { hasText: 'Signing secret' })).toContainText('whsec_');
    await expect(page.locator('td', { hasText: 'https://example.com/shelfspace-hook' })).toBeVisible();
  });
});
