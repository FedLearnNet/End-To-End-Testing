import {expect, Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {LocalApi} from './local-api';

// steps of the connector pages of the local app that more than one scenario takes

export async function continueWizard(page: Page): Promise<void> {
  await page.getByRole('button', {name: 'Continue'}).click();
}

export async function mapColumn(page: Page, column: string, target: string): Promise<void> {
  // first button: "Map To Field", second: "Map to Visit/Time"
  await page.getByRole('row').filter({hasText: column}).first().locator('button.add-field').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Select group').click();
  // option names continue with description and data type
  await page.getByRole('option', {name: new RegExp(`^${target} `)}).click();
  await dialog.getByRole('button', {name: 'Apply'}).click();
  await expect(dialog).toBeHidden();
}

// mapping step: columns named like the schema fields, the patient key by hand; then saved and the run dialog opened
export async function mapAndSave(page: Page, name: string, description: string): Promise<void> {
  await expect(page.getByRole('heading', {name: 'Map Fields'})).toBeVisible();
  await page.getByRole('button', {name: 'Match by name'}).click();
  await mapColumn(page, 'patient_nbr', 'Unique Patient ID');

  await page.getByRole('button', {name: 'Save and Run'}).click();
  const save = page.getByRole('dialog');
  await save.locator('input[formControlName=name]').fill(name);
  await save.locator('textarea[formControlName=description]').fill(description);
  await save.getByRole('button', {name: 'Ok'}).click();
}

// upload dialog of the file import: analysis of the file, then taken over
export async function uploadFile(page: Page, file: string): Promise<void> {
  const upload = page.getByRole('dialog').filter({has: page.locator('.dropzone')});
  await upload.locator('.dropzone input[type=file]').setInputFiles(file);
  await upload.getByRole('button', {name: 'Upload and analyze'}).click();
  await expect(upload.getByText('Analysis complete')).toBeVisible({timeout: 60_000});
  await upload.getByRole('button', {name: 'Use file'}).click();
  await expect(upload).toBeHidden();
}

// run dialog of a connector, opened from its page; a file connector without file (an imported one) asks for it
export async function runConnector(page: Page, name: string, missingFile?: string): Promise<void> {
  const run = page.getByRole('dialog').filter({hasText: `Run ${name}`});
  // after saving, the connector page loads first; a click before that opens nothing
  await expect(async () => {
    if (!await run.isVisible()) {
      await page.getByRole('button', {name: 'Run', exact: true}).click({timeout: 5_000});
    }
    await expect(run).toBeVisible({timeout: 5_000});
  }).toPass({timeout: 60_000});
  if (missingFile) {
    // "Upload" ticks "Import a new File" of the run dialog
    await page.getByRole('dialog').filter({hasText: 'File Missing'}).getByRole('button', {name: 'Upload'}).click();
    await run.locator('input.file-upload-input').setInputFiles(missingFile);
  }
  await run.getByRole('button', {name: 'Run', exact: true}).click({timeout: 2 * 60_000});
  await expect(run).toBeHidden();
}

export interface RunCounts {
  newPatients: number;
  failed?: number;
}

// last run of the connector page: its state from the API, which also has the error, then the Activity Log, which
// can miss an update: ID, Status, Run Date, Duration, New, Deleted, Updated, Failed, Unchanged Patients.
// A run takes about a minute on a CI runner, apps started; the wait ends within the test timeout, so a stuck run is
// reported with its progress.
export async function expectLastRun(page: Page, api: LocalApi, counts: RunCounts, timeout = 100_000): Promise<void> {
  const connectorId = Number(/\/connector\/view\/(\d+)/.exec(page.url())?.[1]);
  expect(connectorId, `connector id in ${page.url()}`).toBeGreaterThan(0);
  const deadline = Date.now() + timeout;
  let run = await api.lastRun(connectorId);
  while (!run || run.status === 'INIT' || run.status === 'RUNNING') {
    if (Date.now() > deadline) {
      throw new Error(`run not done after ${timeout / 1000} s: ${run?.status ?? 'not started'}, `
        + `patient ${run?.currentElementNr ?? 0} of ${run?.expectedElements ?? '?'}`);
    }
    await setTimeout(2_000);
    run = await api.lastRun(connectorId);
  }
  expect(run.status, `run ${run.id}: ${run.errorMessage}`).toBe('FINISHED');

  const lastRun = page.getByRole('table').filter({has: page.getByRole('columnheader', {name: 'New Patients'})})
    .getByRole('row').nth(1).getByRole('cell');
  // cells start with the text of their icon, e.g. "check_circleFinished"
  await expect(lastRun.nth(1)).toHaveText(/Finished$/);
  await expect(lastRun.nth(4)).toHaveText(new RegExp(`^\\D*${counts.newPatients}$`));
  await expect(lastRun.nth(7)).toHaveText(new RegExp(`^\\D*${counts.failed ?? 0}$`));
}

// "Import connector" with a connector JSON, renamed, since names are unique per site
export async function importConnector(page: Page, file: string, name: string): Promise<void> {
  const connector = {...JSON.parse(readFileSync(file, 'utf8')), name};
  await page.getByRole('button', {name: 'Add Connector'}).click();
  await page.getByRole('dialog').getByRole('button', {name: /Import connector/}).click();

  const dialog = page.getByRole('dialog').filter({hasText: 'Connector JSON'});
  await dialog.locator('input.json-file-input').setInputFiles({
    name: basename(file),
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(connector)),
  });
  await expect(dialog.getByText(basename(file))).toBeVisible();
  await dialog.getByRole('button', {name: 'Create'}).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', {name}).click();
}
