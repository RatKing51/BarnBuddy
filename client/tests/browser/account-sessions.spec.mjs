import { test, expect } from '@playwright/test';

// Replace only the identity provider and network in these tests. The router,
// private screens, account state, autosaves and tab notifications are real.
const clerk = `
  import React from './react.js';
  let id = 'user_a';
  const profiles = { user_a: { id, firstName: 'Alex' }, user_b: { id: 'user_b', firstName: 'Blair' } };
  const subscribe = cb => {
    window.addEventListener('test-switch', cb);
    return () => window.removeEventListener('test-switch', cb);
  };
  window.switchAccount = next => { id = next; window.dispatchEvent(new Event('test-switch')); };
  const signedInId = () => React.useSyncExternalStore(subscribe, () => id);
  const getToken = async () => id;
  const has = () => true;
  export const useAuth = () => ({ userId: signedInId(), sessionId: id + '_session', isSignedIn: true, isLoaded: true, getToken, has });
  export const useUser = () => ({ user: profiles[signedInId()] });
  export const ClerkProvider = ({ children }) => children;
  export const UserButton = () => null;
  export const Show = () => null;
  export const CheckoutButton = Show, SubscriptionDetailsButton = Show, SignIn = Show, SignUp = Show;
`;

async function fixture(context, sharedState) {
  const state = sharedState ?? {
    herd: { id: 1, name: 'North pasture', record_version: 1 },
    animal: { id: 2, herd_id: 1, name: 'Clover', species: 'Cattle', status: 'active', record_version: 1 },
    writes: [], revisions: [], preferences: {}, clients: new Set(),
  };
  await context.route(/\/@?[^/]*clerk_react(?:_experimental)?\.js(?:\?|$)/, route =>
    route.fulfill({ contentType: 'text/javascript', body: clerk }));
  await context.route(url => /^\/(auth|api)\//.test(url.pathname), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json, status = 200) => route.fulfill({ json, status, headers: { 'Access-Control-Allow-Origin': '*' } });
    if (path === '/api/site-content') return reply({});
    const headers = request.headers();
    const user = headers.authorization?.split(' ')[1];
    if (!['user_a', 'user_b'].includes(user)) return reply({}, 401);
    if (headers['x-barnbuddy-account'] !== user) return reply({}, 409);
    const client = headers['x-barnbuddy-client'];
    state.clients.add(client);
    const revision = state.revisions.findLastIndex(r => r.client !== client && r.user === user) + 1;
    if (path === '/auth/me') {
      if (state.onSync) await state.onSync(user);
      if (state.syncFails) return reply({}, 503);
      return reply({
        user: { id: user === 'user_a' ? 1 : 2, clerkUserId: user, accountRevision: revision,
          subscription: { isPremium: true }, onboarding: { required: state.onboarding } },
        preferences: user === 'user_a' ? state.preferences : { appTheme: 'light' },
      });
    }
    if (path === '/auth/account-revision') return reply({ revision });
    const herd = user === 'user_a' ? state.herd : { id: 3, name: 'Blair farm', record_version: 1 };
    if (path === '/api/animals/dashboard/bootstrap') return reply({ herds: [herd], selectedHerd: herd, animals: [], careSummary: {} });
    if (path === '/api/herds') return reply([herd]);
    if (request.method() === 'GET' && path === '/api/animals/2') return reply(state.animal);
    if (path === '/auth/preferences' || path === '/api/herds/1' || path === '/api/animals/2') {
      const patch = request.postDataJSON();
      state.writes.push(patch);
      if (state.onSave && await state.onSave(patch) === false) return reply({}, 503);
      const target = path === '/auth/preferences' ? state.preferences : path === '/api/herds/1' ? state.herd : state.animal;
      if (target.record_version !== patch.record_version) {
        return reply({ code: 'STALE_RECORD', error: 'Changed in another session.' }, 409);
      }
      Object.assign(target, patch);
      if (target.record_version) target.record_version++;
      state.revisions.push({ client, user });
      return reply(target);
    }
    if (path.includes('site-content') || path.includes('ffa-chapters')) return reply({});
    return reply([]);
  });
  return state;
}

const nameField = page => page.getByPlaceholder('Animal name', { exact: true });
const herdField = page => page.locator('#herd-name');
const reconnect = page => page.evaluate(() => window.dispatchEvent(new Event('online')));
const reloadButton = page => page.getByRole('button', { name: 'Reload saved data' });

test.use({ hasTouch: true });

test('Open dashboard and the BarnBuddy logo lead back home across workspaces', async ({ context, page }) => {
  test.setTimeout(90000);
  const state = await fixture(context);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  const dashboard = page.getByRole('link', { name: 'Open dashboard' }).first();
  await dashboard.click();
  await expect(page).toHaveURL('/dashboard');
  for (const path of ['/dashboard', '/dashboard/animals', '/admin', '/settings/account', '/settings/herd',
    '/settings/import-assistant', '/advisor', '/dashboard/ffa-projects', '/dashboard/onboarding']) {
    state.onboarding = path === '/dashboard/onboarding';
    if (path !== '/dashboard') await page.goto(path);
    const logo = page.locator('.bb-workspace').getByRole('link', { name: 'BarnBuddy home', exact: true }).filter({ visible: true });
    await expect(logo, path).toHaveAttribute('href', '/');
    await expect(page).toHaveURL(path);
    await expect(logo).toBeInViewport();
    if (page.viewportSize().width < 768) await logo.tap();
    else await logo.click();
    await expect(page).toHaveURL('/');
    await expect(dashboard).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('fast preference changes are ordered and an error rolls back only the failed choice', async ({ context, page }) => {
  const state = await fixture(context);
  const gate = Promise.withResolvers();
  state.onSave = patch => patch.appTheme ? gate.promise : true;
  await page.goto('/settings/account');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  const density = page.getByRole('combobox', { name: 'Dashboard density' });
  await theme.selectOption('light');
  await density.selectOption('compact');
  await expect(theme).toHaveValue('light');
  await expect(density).toHaveValue('compact');
  await expect.poll(() => state.writes).toEqual([{ appTheme: 'light' }]);
  gate.resolve(false);
  await expect.poll(() => state.preferences.dashboardDensity).toBe('compact');
  await expect(theme).toHaveValue('dark');
  await expect(density).toHaveValue('compact');
});

test('another tab receives a herd save, preserves a draft and rejects a stale save', async ({ context, page }) => {
  const state = await fixture(context);
  const other = await context.newPage();
  await Promise.all([page.goto('/settings/herd'), other.goto('/settings/herd')]);
  await expect(herdField(other)).toHaveValue('North pasture');
  const save = p => p.getByRole('button', { name: 'Save changes' }).click();
  await herdField(page).fill('South pasture');
  await save(page);
  await expect(herdField(other)).toHaveValue('South pasture');
  expect(state.clients.size).toBe(2);
  expect(state.writes[0].record_version).toBe(1);
  await herdField(other).fill('My unsaved draft');
  await herdField(page).fill('Barn');
  await save(page);
  await expect(reloadButton(other)).toBeVisible();
  await expect(herdField(other)).toHaveValue('My unsaved draft');
  await save(other);
  await expect(other.getByText('Changed in another session.')).toBeVisible();
  expect(state.herd.name).toBe('Barn');
  state.syncFails = true;
  await reloadButton(other).click();
  await expect(other.getByText(/Couldn’t reload/)).toBeVisible();
  await expect(herdField(other)).toHaveValue('My unsaved draft');
  state.syncFails = false;
  await reloadButton(other).click();
  await expect(herdField(other)).toHaveValue('Barn');
  await expect(reloadButton(page)).toHaveCount(0);
});

test('a failed sync retries after reconnect and a slow response cannot erase typing', async ({ context, page }) => {
  const state = await fixture(context);
  await page.goto('/settings/herd');
  await expect(herdField(page)).toHaveValue('North pasture');
  state.herd.name = 'Other device';
  state.revisions.push({ user: 'user_a', client: 'phone' });
  state.syncFails = true;
  const failed = page.waitForResponse(r => r.status() === 503);
  await reconnect(page);
  await failed;
  await expect(herdField(page)).toHaveValue('North pasture');
  state.syncFails = false;
  const gate = Promise.withResolvers();
  state.onSync = () => gate.promise;
  const started = page.waitForRequest('**/auth/me');
  await reconnect(page);
  await started;
  await herdField(page).fill('Keep me');
  gate.resolve();
  await expect(reloadButton(page)).toBeVisible();
  await expect(herdField(page)).toHaveValue('Keep me');
  await reloadButton(page).click();
  await expect(herdField(page)).toHaveValue('Other device');
});

test('consecutive profile blurs use successive versions and keep both edits', async ({ context, page }) => {
  const state = await fixture(context);
  await page.goto('/dashboard/animal/2');
  await expect(nameField(page)).toHaveValue('Clover');
  const gate = Promise.withResolvers();
  state.onSave = () => gate.promise;
  await nameField(page).fill('Fern');
  await page.getByPlaceholder('Tag number').fill('F-4');
  await page.getByPlaceholder('Tag number').blur();
  await expect.poll(() => state.writes.length).toBe(1);
  gate.resolve();
  await expect.poll(() => state.animal.tag_id).toBe('F-4');
  expect(state.animal.name).toBe('Fern');
  expect(state.writes.map(w => w.record_version)).toEqual([1, 2]);
  await nameField(page).fill('Draft');
  state.animal.name = 'New name';
  state.animal.record_version++;
  await nameField(page).blur();
  await expect(reloadButton(page)).toBeVisible();
  await expect(nameField(page)).toHaveValue('Draft');
  await reloadButton(page).click();
  await expect(nameField(page)).toHaveValue('New name');
});

test('switching users discards a delayed sync and resets the workspace', async ({ context, page }) => {
  const state = await fixture(context);
  await page.goto('/settings/herd');
  await expect(herdField(page)).toHaveValue('North pasture');
  const gate = Promise.withResolvers();
  state.onSync = id => id === 'user_a' ? gate.promise : undefined;
  state.revisions.push({ user: 'user_a', client: 'phone' });
  const started = page.waitForRequest('**/auth/me');
  await reconnect(page);
  await started;
  await page.evaluate(() => window.switchAccount('user_b'));
  await expect(herdField(page)).toHaveValue('Blair farm');
  gate.resolve();
  await expect(page.locator('html')).toHaveClass(/bb-light/);
  await expect(herdField(page)).toHaveValue('Blair farm');
});

test('a separate browser session picks up a saved herd on reconnect without tab messages', async ({ browser, baseURL, context, page }) => {
  const state = await fixture(context);
  const device = await browser.newContext({ baseURL, viewport: { width: 375, height: 812 } });
  try {
    await fixture(device, state);
    await device.addInitScript(() => { delete window.BroadcastChannel; });
    const phone = await device.newPage();
    await Promise.all([page.goto('/settings/herd'), phone.goto('/dashboard?herd=1')]);
    const picker = phone.locator('[data-tour="herd-switcher"]:visible');
    await expect(picker).toHaveValue('1');
    await expect(picker).toContainText('North pasture');
    await herdField(page).fill('New pasture');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(() => state.herd.name).toBe('New pasture');
    await reconnect(phone);
    await expect(picker).toContainText('New pasture');
    await expect(phone).toHaveURL('/dashboard?herd=1');
    await expect(reloadButton(phone)).toHaveCount(0);
  } finally {
    await device.close();
  }
});
