import {expect, Page} from '@playwright/test';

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

// last run in the Activity Log of the connector page:
// ID, Status, Run Date, Duration, New, Deleted, Updated, Failed, Unchanged Patients
export async function expectLastRun(page: Page, counts: RunCounts, timeout = 5 * 60_000): Promise<void> {
  const lastRun = page.getByRole('table').filter({has: page.getByRole('columnheader', {name: 'New Patients'})})
    .getByRole('row').nth(1).getByRole('cell');
  // cells start with the text of their icon, e.g. "check_circleFinished"
  await expect(lastRun.nth(1)).toHaveText(/(Finished|Error|Failed)$/i, {timeout});
  await expect(lastRun.nth(1)).toHaveText(/Finished$/);
  await expect(lastRun.nth(4)).toHaveText(new RegExp(`^\\D*${counts.newPatients}$`));
  await expect(lastRun.nth(7)).toHaveText(new RegExp(`^\\D*${counts.failed ?? 0}$`));
}
