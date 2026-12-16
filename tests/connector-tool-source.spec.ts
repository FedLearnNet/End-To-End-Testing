import {expect, Page, test} from '@playwright/test';
import {continueWizard, expectLastRun, mapAndSave, runConnector} from './support/connector-ui';
import {signIn} from './support/keycloak';
import {LocalApi} from './support/local-api';
import {stack} from './support/stack';
import {US130_SCHEMA} from './support/us130';

// extractor tool with the whole US-130 dataset in its image: 101,766 encounters of 71,518 patients
const EXTRACTOR = 'import-diabetes-130-us-hospitals-for-years-1999-2008';
const PATIENTS = 71_518;

// the DinD site; with a CLI without runtimes every site runs on docker, then the second one
const site = stack.sites.find(candidate => candidate.runtime === 'dind') ?? stack.sites[1] ?? stack.sites[0];

// A site admin builds a connector whose source is a tool from the store: the extractor runs as container on the
// docker daemon of the site and its output is mapped and imported like a file.
test.describe('connector tool source: US-130 extractor', () => {

  test(`${site.name} (${site.runtime}): imports the output of ${EXTRACTOR}`, async ({page}) => {
    test.setTimeout(45 * 60_000);
    await page.goto(`${site.url}/cohort`);
    await signIn(page, site.admin);

    const api = new LocalApi(page.request, site);
    await api.waitForRunnableApp(EXTRACTOR);
    const cohort = await api.createCohort(`US-130 extractor ${site.name} ${Date.now()}`, await api.schemaGlobalId(US130_SCHEMA));

    await page.goto(`${site.url}/cohort/${cohort.id}/connector`);
    const connectorName = `US-130 extractor ${Date.now()}`;
    await createToolConnector(page, connectorName);
    await runConnector(page, connectorName);
    await expectLastRun(page, {newPatients: PATIENTS}, 30 * 60_000);

    expect((await api.cohort(cohort.id)).amountOfPatients).toBe(PATIENTS);
  });
});

async function createToolConnector(page: Page, name: string): Promise<void> {
  await page.getByRole('button', {name: 'Add Connector'}).click();
  await page.getByRole('dialog').getByRole('button', {name: /Create manually/}).click();

  // data source: the extractor among the specific sources from the store
  await page.getByRole('button', {name: EXTRACTOR}).click();
  await continueWizard(page);

  // tool settings: no hyperparameters and inputs
  await expect(page.getByRole('heading', {name: 'Overview'})).toBeVisible();
  await continueWizard(page);

  // the extractor runs in a container and streams its output back
  await expect(page.getByRole('heading', {name: 'Specify Header to Load Preview'})).toBeVisible();
  await page.getByRole('button', {name: 'Start'}).click();
  // outputs: data (the encounters) and ids (code tables); newer local apps ask which ones to import
  const outputs = page.getByRole('combobox', {name: 'Outputs to import'});
  const preview = page.getByRole('columnheader', {name: 'patient_nbr', exact: true});
  await expect(outputs.or(preview).first()).toBeVisible({timeout: 15 * 60_000});
  if (await outputs.isVisible()) {
    await outputs.click();
    await page.getByRole('option', {name: 'data', exact: true}).click();
    await page.keyboard.press('Escape');
  }
  await expect(preview).toBeVisible();
  await continueWizard(page);
  await page.getByRole('dialog').getByRole('button', {name: 'Skip to mapper'}).click();

  await mapAndSave(page, name, 'US-130 dataset from the extractor tool, created by the end-to-end tests');
}
