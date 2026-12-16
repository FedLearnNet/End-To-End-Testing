# FL-Net End-to-End Tests

Tests a whole FL-Net network the way operators run it: the [CLI](https://github.com/FedLearnNet/FL-Net-CLI) starts
one platform and three clients on this machine, [Playwright](https://playwright.dev) drives their web UIs. Part of
FL-Net, the federated learning platform also behind PosyMed.

| Site     | Runtime      | Client runs in                                                  |
|----------|--------------|-----------------------------------------------------------------|
| `site-a` | `docker`     | the Docker of this machine                                      |
| `site-b` | `dind`       | its own Docker-in-Docker container                              |
| `site-c` | `kubernetes` | a pod of the kind cluster `flnet-e2e`, via `kubectl port-forward` |

A CLI without runtimes (before 1.2) runs every site on `docker`, with a warning.

## Documentation

- [FL-Net documentation](https://federated-learning.net/documentation/)

## Quick start

Requirements: Docker with about 12 GB memory and 40 GB free disk, Node 20+, a JDK (`keytool`), `openssl`, `jq`,
`curl`, `unzip`, `kubectl`, [kind](https://kind.sigs.k8s.io), port 443 free and internet access.

```bash
npm install
npx playwright install chromium
npm run stack:up      # platform and three sites, written to .stack/stack.json
npm test              # report with traces of failed tests: npm run report
npm run stack:logs    # container logs in .stack/logs/
npm run stack:down    # removes containers, volumes and the kind cluster
```

`stack:up` can be re-run on an existing stack. Everything lives in `.stack/` (`FLNET_HOME=.stack/home`).

## Scenarios

| Spec                           | Checks                                                                            |
|--------------------------------|-----------------------------------------------------------------------------------|
| `onboarding.spec.ts`           | relay TLS, all sites connected to the platform, site admins sign in              |
| `connector-upload.spec.ts`     | per site a file connector imports one US-130 clinic CSV                           |
| `connector-transforms.spec.ts` | per site the apps `transformer-combine-rows` and `transformer-split-rows` round-trip `diag_1`/`diag_2` |
| `connector-tool-source.spec.ts`| on the DinD site the extractor tool `import-diabetes-130-…` imports 71,518 patients |

The transform connector is imported as JSON (`fixtures/us-130/`): the UI maps an app only to one `column`.

## Settings

| Variable            | Default                                       | Purpose                                         |
|---------------------|-----------------------------------------------|-------------------------------------------------|
| `FLNET`             | `flnet`                                       | CLI command, e.g. `java -jar …/quarkus-run.jar` |
| `E2E_IMAGE_TAG`     | tag of the CLI                                | images to deploy, e.g. `staging`                |
| `E2E_RUNTIMES`      | `site-a=docker site-b=dind site-c=kubernetes` | runtime per site                                |
| `E2E_KUBE_CONTEXT`  | kind cluster, created on demand               | existing cluster instead                        |
| `E2E_CLIENT_MEMORY` | `3g`                                          | memory limit of each local-learning-api         |
| `E2E_WAIT_TIMEOUT`  | `900`                                         | seconds per instance to become healthy          |

More in `stack/lib.sh`.

## Test-only changes

`stack/up.sh` adds a `docker-compose.override.yml` to each deployment, the only difference to a real one:

- a test CA signs `platform.localtest.me` (resolves to `127.0.0.1`); every service that calls the platform trusts it
- the platform imports the US-130 schema and only the three tools of the scenarios
- the tool images are built from their GitHub commits and pushed to the platform registry directly: the platform's
  build pipeline cannot reach a registry with a private CA

## CI

`.github/workflows/e2e.yml` runs nightly for `dev` and on demand for `dev` or `main`: `dev` tests the `staging`
CLI and images, `main` the `latest` ones. Report and logs are uploaded as artifact `e2e-<target>`.
