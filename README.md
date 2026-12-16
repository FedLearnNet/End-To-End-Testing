# FL-Net end-to-end tests

Tests a whole network the way operators run it: `flnet` starts one platform and three clients on this machine,
[Playwright](https://playwright.dev) drives their web UIs. Every site is its own browser context, so one test can
act as the platform and several sites at the same time.

The three clients use the three runtimes of `flnet`:

| Site | Runtime | Client runs in |
|---|---|---|
| `site-a` | `docker` | the Docker of this machine |
| `site-b` | `dind` | its own Docker-in-Docker container |
| `site-c` | `kubernetes` | a DinD pod of the kind cluster `flnet-e2e`, reached through `kubectl port-forward`, restarted when it drops |

A CLI without runtimes (releases before 1.2) runs every site on `docker`, with a warning.

## Run

```bash
npm install
npx playwright install chromium
npm run stack:up      # platform + site-a, site-b, site-c; writes .stack/stack.json
npm test
npm run stack:logs    # on failure: .stack/logs/<instance>.log
npm run stack:down    # removes containers, volumes and directories
```

`stack:up` can be re-run on an existing stack: it reconfigures and restarts it, accounts keep their passwords.
The Playwright report (`npm run report`) holds a trace, screenshot and video of every failed test.

Requirements: Docker with about 12 GB of memory and 40 GB of free disk (DinD and kind pull the client images again;
a full Docker disk shows up as failing imports or HTTP 400s), `openssl`, `keytool` (any JDK), `jq`, `curl`,
`kubectl` and [kind](https://kind.sigs.k8s.io) for the kubernetes site, Node 20+, port 443 free on this machine and
`unzip`, and internet access: `stack:up` builds the tools of the app scenarios from their GitHub repositories.
`stack:down` also deletes the kind cluster.

## CI

`.github/workflows/e2e.yml` runs everything on `ubuntu-latest`: nightly for `dev`, and on demand (Actions → End-to-end
→ Run workflow) for `dev` or `main`. Other repositories can call it with `uses:` and `with: {target: dev}`.

| target | flnet (installed with `install.sh`) | images (`E2E_IMAGE_TAG`) |
|---|---|---|
| `dev` | rolling `staging` release, built from develop | `staging` |
| `main` | rolling `latest` release, built from main | `latest` |

The Playwright report, traces and, on failure, the container logs are uploaded as artifact `e2e-<target>` for 7 days.
To run the same locally: `FLNET_VERSION=staging` for the installer, `E2E_IMAGE_TAG=staging npm run stack:up`.

## Settings

| Variable | Default | |
|---|---|---|
| `FLNET` | `flnet` | CLI command, e.g. `java -jar ../FL-Net-CLI/target/quarkus-app/quarkus-run.jar` to test the source |
| `E2E_IMAGE_TAG` | tag of the CLI | images to deploy, e.g. `staging` or a tag built from the commit under test |
| `E2E_SITES` | `site-a site-b site-c` | sites to start |
| `E2E_RUNTIMES` | `site-a=docker site-b=dind site-c=kubernetes` | runtime per site, `docker` if not listed |
| `E2E_KUBE_CONTEXT` | kind cluster `flnet-e2e`, created on demand | existing cluster for the kubernetes sites instead |
| `E2E_PLATFORM_HOST` | `platform.localtest.me` | host name of the platform; has to resolve to `127.0.0.1` for the tool registry |
| `E2E_REGISTRY_PORT` | `5077` | port on `127.0.0.1` where the platform registry is published for the tool images |
| `E2E_HOST_IP` | gateway of the Docker bridge | IP of this machine as seen from containers, DinD boxes and kind pods |
| `E2E_PLATFORM_BIND_IP` | `0.0.0.0` | interface of the platform nginx (the clients reach it through the Docker host) |
| `E2E_CLIENT_MEMORY` | `3g` | memory limit of the local-learning-api of each client |
| `E2E_WAIT_TIMEOUT` | `900` | seconds `up --wait` may take per instance |

## How the stack is built

Everything lives in `.stack/` (git-ignored), with `FLNET_HOME=.stack/home`, so `~/fl-net` is untouched. The
instances are `e2e-platform` and `e2e-site-a`, ... (compose projects `fl-net-platform-e2e-platform`, ...).

1. A test CA signs a certificate for `platform.localtest.me` (`.stack/certs`). The platform needs a CA-signed
   certificate because the relay verifies TLS.
2. `flnet platform init --no-input` and `flnet platform up --wait`.
3. `kcadm.sh` in the platform Keycloak creates `e2e-admin` (Admin) and one account per site (`e2e-site-a`, ...).
4. Per site: `flnet client init --no-input --network custom --runtime <runtime>` with its platform account,
   `flnet client up --wait`, and `e2e-admin` (Admin) in the client Keycloak. For `kubernetes` the kind cluster is
   created first and the client port forwarded to `localhost` afterwards.
5. `.stack/stack.json` lists URLs, runtimes and accounts for the tests. Passwords are generated per stack in
   `.stack/secrets`.

Commands inside a deployment (`kcadm.sh`, container states, logs) run next to its Docker daemon: in the deployment
directory, in the DinD container (`docker exec`) or in the pod (`kubectl exec`).

`up.sh` adds a `docker-compose.override.yml` next to each generated compose file, the only difference to a real
deployment:

- The platform host resolves to this machine (`extra_hosts`, with `E2E_HOST_IP`, since `host-gateway` inside a DinD
  box is the box itself) in the services that call the platform, and the test CA is trusted there (`SSL_CERT_FILE`
  for the Go controller, a JVM truststore for the Quarkus services), as with an internal hospital CA. CA and
  truststore are copied to `e2e-certs/` in the deployment directory: DinD mounts and Kubernetes copies only that one.
- The local-learning-api of every client gets a memory limit (`E2E_CLIENT_MEMORY`). Its JVM takes 80% of the
  memory it sees, so without limit each client may grow to most of the machine, which all deployments share here.
- The platform enables the client observer (`FLNET_OBSERVER_ENABLED`) that lists connected clients.
- The platform datamodeler imports the US-130 schema at startup (`FLNET_*_IMPORTS_*`).
- The platform imports only the three tools of the app scenarios (`FLNET_TOOL_IMPORTS_WHITELIST`), without building
  them (`FLNET_TOOL_IMPORTS_BUILD_ON_IMPORT=NEVER`), and publishes its registry on `127.0.0.1:5077`.
- The relay trusts the test CA too: it checks its own certificate and otherwise stops listening on TCP while the
  container keeps running.

The platform's own tool build pipeline cannot push here: it pushes with buildx from a BuildKit container, which neither
resolves the platform host to this machine nor trusts the test CA, and a plain `docker push` sends no credentials,
since nginx leaves `GET /v2/` open. So `up.sh` reads slug, repository and commit of each tool from the tool imports
in the deployed global-learning-api, builds `<repository>.git#<commit>`, pushes it to the registry directly as
`tools/<slug>:<commit>` and restarts global-learning-api, whose import then finds the images. Build logs go to
`.stack/logs/tool-<slug>.log`.

Tools run as containers on the Docker daemon of their site, pulled from the platform registry through its nginx, as
in a real deployment. Public DNS resolves
`*.localtest.me` to `127.0.0.1`, so the daemon of this machine reaches the registry without `/etc/hosts` entry, and
treats it, like every loopback registry, as insecure, so without the test CA. The daemons of the DinD boxes get a
hosts entry and `/etc/docker/certs.d/<platform host>/ca.crt` after every `up` instead.

The browser resolves the platform host to `127.0.0.1` itself (`--host-resolver-rules`). Clients are served on
`http://localhost:<port>`.

## Scenarios

| Spec | Checks |
|---|---|
| `onboarding.spec.ts` | the relay accepts TLS for the platform domain; the platform admin sees all three sites connected; every site admin signs in to their client |
| `connector-upload.spec.ts` | per site: a US-130 cohort (via API), then in the UI a new file connector with one clinic CSV (`fixtures/us-130/clinic_00{1,2,3}.csv`), "Match by name" plus `patient_nbr` → Unique Patient ID, run; checks the run finished with 778 / 779 / 777 new and 0 failed patients |
| `connector-transforms.spec.ts` | per site: "Import connector" with `fixtures/us-130/connector-app-transform.json`, run with the clinic CSV: the app `transformer-combine-rows` combines `diag_1` and `diag_2`, Remove Columns drops them, the app `transformer-split-rows` splits them apart again; checks the same patients as the plain import |
| `connector-tool-source.spec.ts` | on the DinD site: a new connector with the extractor tool `import-diabetes-130-us-hospitals-for-years-1999-2008` as source, started in the wizard, output `data` mapped and imported; checks 71,518 new patients |

The connector with app transformers is imported as JSON: the transformer dialog of the local app maps an app only
to one `column`, not to the inputs `a` and `b` that combine and split need.

The US-130 schema reaches the platform through the datamodeler auto-import (enabled in the override, as in the dev
profile). The clinic files are copies of `Learning-APIs/local-learning-api/src/main/resources/connectors/`.

New scenarios go to `tests/<scenario>.spec.ts`. Prepare data through APIs or `kcadm`, and use the UI only for the
steps the scenario is about. Credentials and URLs come from `stack` in `tests/support/stack.ts`.
