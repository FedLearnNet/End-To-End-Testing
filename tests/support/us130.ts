import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export const US130_SCHEMA = '2026-04us130_diabetes_schema';

export interface Clinic {
  file: string;
  // distinct patient_nbr
  patients: number;
}

// one clinic of the US-130 dataset per site
export const CLINICS: Clinic[] = [
  {file: 'clinic_001.csv', patients: 778},
  {file: 'clinic_002.csv', patients: 779},
  {file: 'clinic_003.csv', patients: 777},
];

export function fixture(name: string): string {
  return join(__dirname, '..', '..', 'fixtures', 'us-130', name);
}

export function clinicFile(clinic: Clinic): string {
  return fixture(clinic.file);
}

export interface Diagnoses {
  patient: string;
  diag1: string;
  diag2: string;
}

// a patient with a single encounter whose first two diagnoses are codes like 250.83 or V45, which no other column
// of the patient holds
export function sampleDiagnoses(clinic: Clinic): Diagnoses {
  const [header, ...rows] = readFileSync(clinicFile(clinic), 'utf8').trim().split('\n').map(line => line.split(','));
  const column = (name: string) => header.indexOf(name);
  const encounters = new Map<string, number>();
  rows.forEach(row => encounters.set(row[column('patient_nbr')], (encounters.get(row[column('patient_nbr')]) ?? 0) + 1));
  const code = /^(?=.*[.A-Z])[0-9A-Z.]+$/;
  const row = rows.find(candidate => encounters.get(candidate[column('patient_nbr')]) === 1
    && code.test(candidate[column('diag_1')]) && code.test(candidate[column('diag_2')])
    && candidate[column('diag_1')] !== candidate[column('diag_2')]);
  if (!row) {
    throw new Error(`no patient with distinct diagnosis codes in ${clinic.file}`);
  }
  return {patient: row[column('patient_nbr')], diag1: row[column('diag_1')], diag2: row[column('diag_2')]};
}
