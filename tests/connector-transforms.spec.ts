import {expect, Page, test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {expectLastRun, runConnector} from './support/connector-ui';
import {signIn} from './support/keycloak';
import {LocalApi} from './support/local-api';
import {stack} from './support/stack';
import {CLINICS, clinicFile, fixture, sampleDiagnoses, US130_SCHEMA} from './support/us130';

// round trip of two app-based transformers with a built-in between them: transformer-combine-rows combines
// diag_1 and diag_2, Remove Columns drops them, transformer-split-rows splits them apart again
const CONNECTOR = fixture('connector-app-transform.json');
const TRANSFORMER_APPS = ['transformer-combine-rows', 'transformer-split-rows'];

// A site admin imports a connector with app-based transformations and runs it on a clinic export. The apps run as
// containers on the docker daemon of the site, pulled from the platform registry.
test.describe('connector transforms: combine and split with apps', () => {

  stack.sites.forEach((site, index) => {
    const clinic = CLINICS[index % CLINICS.length];

    test(`${site.name} (${site.runtime}): combines and splits diagnoses of ${clinic.file}`, async ({page}) => {
      // the platform builds the tools at startup, the first test waits for it
      test.setTimeout(30 * 60_000);
      await page.goto(`${site.url}/cohort`);
      await signIn(page, site.admin);

      const api = new LocalApi(page.request, site);
      for (const app of TRANSFORMER_APPS) {
        await api.waitForRunnableApp(app);
      }
      const cohort = await api.createCohort(`US-130 transforms ${site.name} ${Date.now()}`, await api.schemaGlobalId(US130_SCHEMA));

      await page.goto(`${site.url}/cohort/${cohort.id}/connector`);
      const connectorName = `US-130 app transforms ${Date.now()}`;
      await importConnector(page, connectorName);
      await page.getByRole('link', {name: connectorName}).click();
      await runConnector(page, connectorName, clinicFile(clinic));
      await expectLastRun(page, {newPatients: clinic.patients}, 15 * 60_000);

      expect((await api.cohort(cohort.id)).amountOfPatients).toBe(clinic.patients);
      // the split restored the combined diagnoses: a lost or swapped value would be missing here
      const sample = sampleDiagnoses(clinic);
      const values = (await api.patient(cohort.id, sample.patient)).dataEntries.map(entry => String(entry.value));
      expect(values).toEqual(expect.arrayContaining([sample.diag1, sample.diag2]));
    });
  });
});

// "Import connector" with the connector JSON, renamed, since names are unique per site
async function importConnector(page: Page, name: string): Promise<void> {
  const connector = {...JSON.parse(readFileSync(CONNECTOR, 'utf8')), name};
  await page.getByRole('button', {name: 'Add Connector'}).click();
  await page.getByRole('dialog').getByRole('button', {name: /Import connector/}).click();

  const dialog = page.getByRole('dialog').filter({hasText: 'Connector JSON'});
  await dialog.locator('input.json-file-input').setInputFiles({
    name: 'connector-app-transform.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(connector)),
  });
  await expect(dialog.getByText('connector-app-transform.json')).toBeVisible();
  await dialog.getByRole('button', {name: 'Create'}).click();
  await expect(dialog).toBeHidden();
}
