# VEYQORA

VEYQORA is a code-change impact and risk prediction platform. The repository keeps the React client, Node.js API, and Python analysis service independent.

## Architecture

```text
frontend (React + Vite)  -->  backend (Express MVC)  -->  analysis-engine (FastAPI)
                                      |
                                      +--> MongoDB (user accounts)
local-companion (loopback only) ----^
```

Authentication and GitHub repository integration are implemented. The analysis service scans repository source at a selected commit, compares changed files with their first parent, resolves imports, and reports reverse dependency paths. It also offers a gated, explainable baseline estimate trained from completed GitHub CI/check outcomes when sufficient labeled history is available.

```text
Veyqora/
|-- frontend/                 React UI
|-- backend/                  Node.js + Express MVC API
|   |-- src/
|       |-- config/
|       |-- controllers/
|       |-- jobs/
|       |-- middleware/
|       |-- models/
|       |-- routes/
|       |-- services/
|-- analysis-engine/          Python + FastAPI service
|   |-- app/
|   |-- git_analyzer/
|   |-- ast_parser/             Tree-sitter source parsing
|   |-- dependency_engine/      Repository dependency and impact graph
|   |-- history_analyzer/
|   |-- prediction_engine/
|   |-- report_generator/
|-- local-companion/          Optional local Git working-tree reader
|-- infrastructure/           Infrastructure and environment configuration
```

MongoDB is the selected database because VEYQORA's application requirements specify the MERN stack. PostgreSQL from the reference image is intentionally not added as a second, conflicting database. Redis and Docker can be introduced when background analysis jobs or container deployment are implemented.

## Prerequisites

- Node.js 20.19+ (or 22.12+) and npm
- Python 3.11+ for the analysis service

The frontend can be viewed without a database. Registration and login require a running MongoDB instance.

## Run locally

Install dependencies once in each Node.js application:

```powershell
cd frontend
npm install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

In another terminal:

```powershell
cd backend
npm install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Generate JWT_SECRET and GITHUB_TOKEN_ENCRYPTION_KEY with:
# node -e "const c=require('node:crypto'); console.log('JWT_SECRET='+c.randomBytes(32).toString('hex')); console.log('GITHUB_TOKEN_ENCRYPTION_KEY='+c.randomBytes(32).toString('hex'))"
# Add both generated values to .env and configure MONGODB_URI.
npm run dev
```

For local development, the example MongoDB URI expects MongoDB running on `127.0.0.1:27017`. Alternatively, set `MONGODB_URI` to a MongoDB Atlas connection string in `backend/.env`. Preserve any existing `.env` file and add newly required variables to it; keep it private and never put secrets in source control.

In a third terminal (after Python is installed):

```powershell
cd analysis-engine
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
# Optional: download grammars during setup to avoid first-analysis network downloads.
python -c "from tree_sitter_language_pack import Pack; Pack.new().download(['javascript', 'typescript', 'tsx', 'python', 'java'])"
if (!(Test-Path .env)) { Copy-Item .env.example .env }
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open the Vite URL shown in the frontend terminal (normally `http://localhost:5173`). The Node API health endpoint is `http://localhost:5000/api/health`, and the analysis service health endpoint is `http://localhost:8000/health`.

Run the backend's focused test and the frontend production build:

```powershell
cd backend
npm test
cd ..\frontend
npm run build
```

Run the analysis engine's unit tests:

```powershell
cd analysis-engine
python -m unittest discover -s tests -v
```

## Authentication API

- `POST /api/auth/register` — create an account (`name`, `email`, `password`)
- `POST /api/auth/login` — authenticate with email and password
- `POST /api/auth/logout` — clear the session cookie
- `GET /api/auth/me` — return the authenticated user's profile

Passwords are hashed with bcrypt. The signed JWT is kept in an HTTP-only cookie and is never returned to frontend JavaScript. Authentication mutations are rate-limited and restricted to the configured `FRONTEND_ORIGIN`. In production, set `NODE_ENV=production` and serve over HTTPS; the session cookie then uses `Secure` and `SameSite=None` for cross-origin frontend/API deployments. For stricter browser privacy compatibility, use frontend and API custom domains on the same site.

## GitHub repository API

- `GET /api/github/connection` — read the connected GitHub account status.
- `POST /api/github/connection` — verify and connect a GitHub access token.
- `DELETE /api/github/connection` — remove the stored GitHub connection.
- `GET /api/github/repositories?page=1` — list accessible repositories (100 per page).
- `GET /api/github/repositories/:owner/:repository/commits?page=1` — retrieve 30 commits per page.
- `GET /api/github/repositories/:owner/:repository/commits/:sha/diff` — retrieve a commit diff, capped at 2 MB.
- `POST /api/github/repositories/:owner/:repository/commits/:sha/analysis` — scan repository dependencies and analyze a selected commit.
- `GET /api/github/analyses` — list the authenticated user's 20 most recent saved analysis reports.
- `GET /api/github/analyses/:analysisId` — retrieve one of that user's saved visual reports.

Create a fine-grained GitHub personal access token limited to the repositories VEYQORA should inspect, with read-only **Metadata** and **Contents** permissions. Read-only **Actions** and **Commit statuses** permissions are additionally required to collect workflow-check and commit-status labels for the ML baseline. Without those permissions, source analysis still works, but risk prediction may report insufficient data. Enter the token in the authenticated repository explorer; do not put it in `VITE_` variables. The backend verifies the token with GitHub, encrypts it using AES-256-GCM before MongoDB storage, and never returns or logs it. `GITHUB_TOKEN_ENCRYPTION_KEY` is a required 32-byte key encoded as 64 hex characters; losing it means stored tokens must be reconnected.

The analysis endpoint downloads a bounded commit archive and previous versions of changed source files through the Node API, then sends source snapshots (never the GitHub token) to FastAPI. Tree-sitter parses JavaScript, TypeScript, Python, and Java imports, declarations, and exports. The report resolves relative imports and TypeScript `paths` aliases from `tsconfig.json`/`jsconfig.json`, lists unchanged direct and transitive dependents with line-level evidence, compares import/export/function-signature changes, and detects static Express-style JavaScript/TypeScript route changes. Dynamic and unresolved imports are called out explicitly. Repository snapshots are limited to 20 MB compressed, 50 MB of source, 5,000 source files, and 1 MB per file; previous versions are capped at 5 MB total. Warnings disclose skipped or truncated analysis.

Completed reports are saved per authenticated user and repository/commit. The saved visual report includes risk-prediction metrics, changed-file summaries, bounded dependency findings, warnings, and limitations; it does not persist GitHub tokens, source snapshots, or the full dependency graph. Re-analyzing the same commit refreshes that user's saved report.

## Pre-Commit Analyzer

The browser and hosted backend cannot read a developer's local disk. For local working-tree analysis, VEYQORA uses the optional `local-companion` process, which is deliberately restricted to one explicitly selected Git repository and binds only to `127.0.0.1`. It reads Git status/diffs and source context; it never runs repository code, creates a commit, or pushes changes.

Start the companion in a separate terminal, from the project root:

```powershell
cd local-companion
npm start -- --repo "C:\path\to\your\repository"
```

By default, the companion allows the local frontend origin `http://localhost:5173` and listens on `http://127.0.0.1:8731`. If the frontend uses a different origin, pass that exact origin when starting the companion, for example `npm start -- --repo "C:\repos\my-app" --origin "http://localhost:5173"`. Keep this process running while using the analyzer. Paste its one-time pairing code into the authenticated VEYQORA Pre-Commit Analyzer page; the code stays in browser memory only and is discarded when disconnected or the page is closed.

The companion detects staged, unstaged, untracked, deleted, and renamed changes against the selected base commit. The default base is current `HEAD`; choosing an older base includes all changes since that commit. Refresh to see saved edits. The page checks for updates periodically and marks a previous report outdated when its snapshot changes. Click **Analyze Before Commit** to revalidate the snapshot, collect bounded source context, and send the analysis to the authenticated Node backend. To build the repository-wide dependency graph, the source map includes supported source files and module configuration (JavaScript, TypeScript, Python, Java, and TypeScript path config), not Git history, binaries, dependency folders, or arbitrary repository files. Environment and sensitive key files are excluded or redacted. The backend never forwards GitHub tokens to FastAPI; if the repository has a supported GitHub origin, it retrieves optional historical check outcomes server-side using the user's encrypted token.

The local companion requires a browser that permits the frontend to contact a loopback service. It validates the exact configured origin and pairing code, and supports Private Network Access preflight. Configure `VITE_LOCAL_COMPANION_URL` in the frontend only if the companion uses a non-default loopback port. For a deployed frontend, start the companion with that exact HTTPS frontend origin; the developer still runs the companion locally.

Pre-commit reports are stored per authenticated user, local repository identifier, and exact snapshot. They contain bounded file/change metadata, risk output, findings, and a bounded impact graph, but do not store source snapshots or raw diffs. The frontend/backend endpoint is `POST /api/pre-commit/analyses`; report history and detail are available at `GET /api/pre-commit/reports` and `GET /api/pre-commit/reports/:reportId`. This API requires the VEYQORA session cookie; analysis submissions also require the configured frontend origin and are rate-limited.

### ML risk estimate

For an analysis request, the backend fetches up to 50 recent commits and their changed-file metadata, completed GitHub check runs, and combined commit statuses. The selected commit is excluded from training; only commits with an unambiguous completed pass/failure label are sent to the Python service. Source code and GitHub credentials are not included in this training history. The model uses a logistic-regression baseline over change metadata (file/line counts, tests, manifests, languages, and touched areas).

No score is returned unless there are at least 30 labeled commits, at least 5 in each outcome class, and stratified cross-validation ROC-AUC exceeds chance. The report shows the validation metrics, sample counts, and the strongest model feature contributions. The score is an **uncalibrated estimate of completed GitHub CI/check failure**, not a prediction of all side effects or a guarantee. A non-predictive or under-sampled result deliberately shows no score. This is a small per-analysis baseline; it is not a claim of production accuracy, and the model is retrained from the fetched history for each request. Its random stratified folds may place related commits in both training and validation, so the metrics do not prove future-commit generalization. The analyzer does not execute tests or prove runtime call graphs. Set `ANALYSIS_ENGINE_URL` in `backend/.env` when the analysis service is not at its default local URL.

## Environment

Copy each service's `.env.example` to `.env` before changing local configuration. Do not commit `.env` files or place access tokens in frontend environment variables. Only variables prefixed with `VITE_` are intended for the browser.

## Render: Python analysis service

For a native Render Python web service, set the root directory to `analysis-engine`, use Python 3.11 or newer, and configure:

```text
Build command: CARGO_HOME=/tmp/cargo pip install -r requirements.txt
Start command: uvicorn app.main:app --host 0.0.0.0 --port $PORT
Health check path: /health
```

`tree-sitter-language-pack` is pinned to 2.0.0 because its Linux x86-64 wheel supports glibc 2.34; newer tested releases require glibc 2.38 and otherwise fall back to a Rust build. The writable `CARGO_HOME` also prevents Cargo cache writes from targeting Render's read-only `/usr/local/cargo` if a source build is needed. Keep this analysis service private or add authenticated service-to-service access before exposing it publicly.

## Next milestones

1. Persisted analysis history and downloadable reports.
2. Broader model evaluation on larger, temporally held-out repository histories.
3. Background analysis jobs for large repositories.
