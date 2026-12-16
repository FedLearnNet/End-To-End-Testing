import {expect, Page, test} from '@playwright/test';
import {continueWizard, expectLastRun, mapAndSave, runConnector, uploadFile} from './support/connector-ui';
import {CLINICS, clinicFile, US130_SCHEMA} from './support/us130';
import {signIn} from './support/keycloak';
import {LocalApi} from './support/local-api';
import {stack} from './support/stack';

// A site admin brings local data into a cohort: new file connector, upload, column mapping, run.
test.describe('connector upload: US-130, one clinic per site', () => {

  stack.sites.forEach((site, index) => {
    const clinic = CLINICS[index % CLINICS.length];

    test(`${site.name} (${site.runtime}): imports ${clinic.file} through a new connector`, async ({page}) => {
      await page.goto(`${site.url}/cohort`);
      await signIn(page, site.admin);

      // the cohort is the precondition, not the subject of this scenario
      const api = new LocalApi(page.request, site);
      const cohort = await api.createCohort(`US-130 ${site.name} ${Date.now()}`, await api.schemaGlobalId(US130_SCHEMA));

      await page.goto(`${site.url}/cohort/${cohort.id}/connector`);
      // connector names are unique per site
      const connectorName = `${clinic.file} import ${Date.now()}`;
      await createFileConnector(page, clinicFile(clinic), connectorName);
      await runConnector(page, connectorName);
      await expectLastRun(page, api, {newPatients: clinic.patients});

      expect((await api.cohort(cohort.id)).amountOfPatients).toBe(clinic.patients);
    });
  });
});

async function createFileConnector(page: Page, csv: string, name: string): Promise<void> {
  await page.getByRole('button', {name: 'Add Connector'}).click();
  await page.getByRole('dialog').getByRole('button', {name: /Create manually/}).click();

  // data source
  await page.locator('mat-card-title', {hasText: 'File Import'}).click();
  await continueWizard(page);

  // file
  await page.getByRole('button', {name: 'Upload file'}).click();
  await uploadFile(page, csv);
  await expect(page.getByText('File ready')).toBeVisible();
  await continueWizard(page);

  // headers
  await expect(page.getByRole('heading', {name: 'Specify Header to Load Preview'})).toBeVisible();
  await continueWizard(page);
  await page.getByRole('dialog').getByRole('button', {name: 'Skip to mapper'}).click();

  await mapAndSave(page, name, 'US-130 clinic export, created by the end-to-end tests');
}
