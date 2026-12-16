import {expect, test} from '@playwright/test';
import {signIn} from './support/keycloak';
import {relayHandshake} from './support/relay';
import {stack} from './support/stack';

// Network as an operator finds it after 'flnet platform up' and 'flnet client up' on three sites.
test.describe('onboarding: one platform, three sites', () => {

  // learning traffic goes through the relay, which a container status does not show
  test('the relay accepts TLS for the platform domain', async () => {
    await relayHandshake(stack.platform.relayPort, stack.platform.host, stack.platform.caFile);
  });

  test('the platform sees every site connected', async ({page}) => {
    const observer = `${stack.platform.url}/admin/observer`;
    await page.goto(observer);
    await signIn(page, stack.platform.admin);

    const connected = page.getByRole('heading', {name: /Connected clients/});
    // sites connect in the background after start; after login the platform sometimes lands on its home page
    await expect(async () => {
      await page.goto(observer);
      await expect(connected).toHaveText(new RegExp(`Connected clients\\s*\\(${stack.sites.length}\\)`), {timeout: 10_000});
    }).toPass({timeout: 3 * 60_000, intervals: [5_000]});
  });

  for (const site of stack.sites) {
    test(`${site.name} (${site.runtime}): the site admin signs in to the client`, async ({page}) => {
      await page.goto(`${site.url}/admin`);
      await signIn(page, site.admin);

      await expect(page.getByText('Operate shared runtime infrastructure')).toBeVisible();
    });
  }
});
