import {APIRequestContext, expect} from '@playwright/test';
import {Site} from './stack';

export interface Cohort {
  id: number;
  name: string;
  amountOfPatients: number;
}

export interface Patient {
  externalPatientId: string;
  dataEntries: {schemaNodeId: number; value: unknown}[];
}

interface StoreAppVersion {
  imageName?: string;
}

interface StoreApp {
  slug: string;
  versions?: StoreAppVersion[];
}

export interface ConnectorRun {
  id: number;
  status: 'INIT' | 'RUNNING' | 'FINISHED' | 'ERROR';
  errorMessage?: string;
  expectedElements?: number;
  currentElementNr?: number;
}

interface LocalSchema {
  globalId: string;
  name: string;
}

// local-learning-api of a site, called with the session of a signed-in browser context
export class LocalApi {
  private readonly base: string;

  constructor(private readonly request: APIRequestContext, site: Site) {
    this.base = `${site.url}/local-learning-api`;
  }

  // platform schemas the site can subscribe to
  async schemaGlobalId(name: string): Promise<string> {
    let schemas: LocalSchema[] = [];
    // the platform imports its schemas in the background after start
    await expect(async () => {
      schemas = await this.get<LocalSchema[]>('/schema');
      expect(schemas.map(schema => schema.name)).toContain(name);
    }).toPass({timeout: 3 * 60_000, intervals: [5_000]});
    return schemas.find(schema => schema.name === name)!.globalId;
  }

  // copies the platform schema into the site, slow on first use
  async createCohort(name: string, globalSchemaId: string): Promise<Cohort> {
    return this.post<Cohort>('/cohort', {name, description: 'Created by the end-to-end tests', globalSchemaID: globalSchemaId}, 2 * 60_000);
  }

  // stack:up pushes the tool images before the tests; the store of a site shows them once it synced with the platform
  async waitForRunnableApp(slug: string): Promise<void> {
    await expect(async () => {
      const response = await this.request.get(`${this.base}/store/app/${slug}`);
      expect(response.status(), `GET /store/app/${slug}`).toBe(200);
      const app = await response.json() as StoreApp;
      expect(app.versions?.some(version => !!version.imageName), `image of ${slug}`).toBeTruthy();
    }).toPass({timeout: 60_000, intervals: [5_000]});
  }

  // newest run of a connector, with the error the Activity Log only shows as icon
  async lastRun(connectorId: number): Promise<ConnectorRun | undefined> {
    const runs = await this.get<ConnectorRun[]>(`/connectors/runs/connectors/${connectorId}`);
    return runs.sort((a, b) => b.id - a.id)[0];
  }

  async cohort(id: number): Promise<Cohort> {
    return this.get<Cohort>(`/cohort/${id}`);
  }

  async patient(cohortId: number, externalPatientId: string): Promise<Patient> {
    return this.get<Patient>(`/cohort/${cohortId}/data/patient/by-external-id/${externalPatientId}`);
  }

  private async get<T>(path: string): Promise<T> {
    const response = await this.request.get(this.base + path);
    expect(response.status(), `GET ${path}`).toBe(200);
    return response.json() as Promise<T>;
  }

  private async post<T>(path: string, body: unknown, timeout = 30_000): Promise<T> {
    // the session cookie only counts for writes with this header (CSRF)
    const response = await this.request.post(this.base + path, {data: body, headers: {'X-Requested-With': 'XMLHttpRequest'}, timeout});
    expect(response.ok(), `POST ${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
    return response.json() as Promise<T>;
  }
}
