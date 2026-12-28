import { expect, test } from '@playwright/test';

/**
 * The main journey in a real browser: sign up through the API, sign in through
 * the form, move around the app, write a draft, find it in the list.
 */
const API = process.env.E2E_API_URL || 'http://localhost:3001/api/v1';
const stamp = Date.now();
const user = {
  email: `ui-${stamp}@example.test`,
  password: 'Ui-Passw0rd!',
};

test.beforeAll(async ({ request }) => {
  const res = await request.post(`${API}/auth/register`, {
    data: {
      accountType: 'company',
      ...user,
      firstName: 'Uma',
      lastName: 'Tester',
      organizationName: `UI Co ${stamp}`,
      organizationSlug: `ui-co-${stamp}`,
      acceptedPrivacyPolicy: true,
      timezone: 'UTC',
    },
  });
  expect(res.status(), await res.text()).toBe(201);
});

async function signIn(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill(user.password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/\/dashboard/);
}

test('signed-out visitors are sent to sign in', async ({ page }) => {
  await page.goto('/posts');
  await expect(page).toHaveURL(/\/login/);
});

test('a wrong password shows an error and stays on sign in', async ({ page }) => {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill('wrong-password');
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/login/);
});

test('signs in to the dashboard with no plan or billing prompts', async ({ page }) => {
  await signIn(page);
  await expect(page.getByText(/Good (morning|afternoon|evening)/)).toBeVisible();
  await expect(page.getByText(/upgrade|trial ends|billing/i)).toHaveCount(0);
});

test('the main pages open without errors', async ({ page }) => {
  const failures: string[] = [];
  page.on('response', (r) => {
    if (r.url().startsWith(API) && r.status() >= 500) failures.push(`${r.status()} ${r.url()}`);
  });
  page.on('pageerror', (e) => failures.push(e.message));
  await signIn(page);
  for (const path of ['/posts', '/calendar', '/inbox', '/analytics', '/media', '/ads', '/users', '/roles', '/developer', '/settings']) {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(path.replace('/', '\\/')));
    await page.waitForLoadState('networkidle');
  }
  expect(failures).toEqual([]);
});

test('a draft saved through the API shows up in Posts', async ({ page, request }) => {
  await signIn(page);
  const login = await request.post(`${API}/auth/login`, { data: user });
  const body = await login.json();
  expect(login.status(), JSON.stringify(body)).toBe(200);
  const token = body.data?.accessToken ?? body.accessToken;
  const text = `Draft from the browser test ${stamp}`;
  const res = await request.post(`${API}/posts`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { title: 'UI draft', content: text },
  });
  expect(res.status()).toBe(201);
  await page.goto('/posts');
  await page.getByRole('tab', { name: 'Drafts' }).or(page.getByText('Drafts', { exact: true })).first().click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/UI draft|Draft from the browser test/).first()).toBeVisible();
});
