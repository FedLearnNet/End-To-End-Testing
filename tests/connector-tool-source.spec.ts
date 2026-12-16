import {expect, test} from '@playwright/test';
import {expectLastRun, importConnector, runConnector} from './support/connector-ui';
import {signIn} from './support/keycloak';
import {LocalApi} from './support/local-api';
import {stack} from './support/stack';
import {fixture, US130_SCHEMA} from './support/us130';

// extractor tool with the whole US-130 dataset in its image: 101,766 encounters of 71,518 patients
const EXTRACTOR = 'import-diabetes-130-us-hospitals-for-years-1999-2008';
// the connector keeps the encounters with race Asian: a CI runner loads about 40 patients per second, the whole
// dataset would take half an hour
const CONNECTOR = fixture('connector-app-source.json');
const PATIENTS = 517;

// the DinD site; with a CLI without runtimes every site runs on docker, then the second one
const site = stack.sites.find(candidate => candidate.runtime === 'dind') ?? stack.sites[1] ?? stack.sites[0];

// A site admin imports a connector whose source is a tool from the store: the extractor runs as container on the
// docker daemon of the site and its output is filtered, mapped and imported like a file.
test.describe('connector tool source: US-130 extractor', () => {

  test(`${site.name} (${site.runtime}): imports a slice of the output of ${EXTRACTOR}`, async ({page}) => {
    await page.goto(`${site.url}/cohort`);
    await signIn(page, site.admin);

    const api = new LocalApi(page.request, site);
    await api.waitForRunnableApp(EXTRACTOR);
    const cohort = await api.createCohort(`US-130 extractor ${site.name} ${Date.now()}`, await api.schemaGlobalId(US130_SCHEMA));

    await page.goto(`${site.url}/cohort/${cohort.id}/connector`);
    const connectorName = `US-130 extractor ${Date.now()}`;
    await importConnector(page, CONNECTOR, connectorName);
    await runConnector(page, connectorName);
    await expectLastRun(page, api, {newPatients: PATIENTS});

    expect((await api.cohort(cohort.id)).amountOfPatients).toBe(PATIENTS);
  });
});
