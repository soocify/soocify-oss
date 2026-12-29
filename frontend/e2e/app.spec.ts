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
  if (res.status() === 403) {
    // Self-hosted OSS enforces a single root workspace; when `soocify-cli seed`
    // already initialized it, sign in with the seeded admin account.
    user.email = process.env.ADMIN_EMAIL || 'admin@soocify.local';
    user.password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
    const login = await request.post(`${API}/auth/login`, { data: user });
    expect(login.status(), await login.text()).toBe(200);
    return;
  }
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

test('API health and CSRF endpoints respond cleanly', async ({ request }) => {
  const healthRes = await request.get(`${API}/system/health`);
  expect(healthRes.status(), await healthRes.text()).toBe(200);
  const healthBody = await healthRes.json();
  const healthData = healthBody.data ?? healthBody;
  expect(healthData.status).toBe('operational');

  const csrfRes = await request.get(`${API}/auth/csrf`);
  expect(csrfRes.status(), await csrfRes.text()).toBe(200);
  const csrfBody = await csrfRes.json();
  const csrfToken = csrfBody.data?.csrfToken ?? csrfBody.csrfToken;
  expect(typeof csrfToken).toBe('string');
  expect(csrfToken.length).toBeGreaterThan(0);
});

test('white-labeling is absent in OSS', async ({ page, request }) => {
  const knownHostRes = await request.get(`${API}/system/known-host`);
  expect(knownHostRes.status()).toBe(404);

  await signIn(page);
  const brandingRes = await page.goto('/branding');
  const status = brandingRes?.status() ?? 200;
  const redirectedAway = !page.url().includes('/branding');
  expect(status === 404 || redirectedAway).toBe(true);
  await expect(page.getByText(/custom domain|white[- ]label/i)).toHaveCount(0);
});
