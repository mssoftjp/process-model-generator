# Process Model Generator

Turn interview notes into a process brief that shows who does what, what each step depends on, and where the evidence runs out. When you're ready to draw, generate a BPMN or JIS-style swimlane diagram as an SVG or an editable Excel workbook.

[Install both skills or choose one](#installation) · [Start with notes](#quick-start) · [Run the CLI](#4-use-the-cli-directly)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)

## Example Output

The same [dispatch-of-goods workflow](skills/process-model-generator/examples/dispatch-of-goods.flow)—with three lanes and parallel, exclusive, and inclusive gateways—rendered in both orientations by the bundled compiler.

### Horizontal

![Horizontal dispatch-of-goods swimlane diagram](skills/process-model-generator/assets/dispatch-of-goods-horizontal.png)

### Vertical

<img src="skills/process-model-generator/assets/dispatch-of-goods-vertical.png" alt="Vertical dispatch-of-goods swimlane diagram" width="700">

## Two Skills, Standalone or Together

- **[Business Process Interview](skills/business-process-interview/SKILL.md)** (`$business-process-interview`) helps you prepare questions, choose what to ask next, or reconstruct a process from notes and transcripts. You can use the brief on its own.
- **[Process Model Generator](skills/process-model-generator/SKILL.md)** (`$process-model-generator`) turns a description or reviewed brief into a text model (`.flow`) and a diagram. It can also render existing `.flow` files or BPMN 2.0 XML. Direct XML rendering uses BPMN style only.

## Key Features

- **Interview guidance in your language.** Prepare for documentation, handover, system replacement, improvement, or new-process design. You can start even if nobody has identified a problem.
- **Traceable decisions.** Connect each handoff, condition, and exception to its source. Keep reported practice, proposals, disputed steps, and unanswered questions separate.
- **Reproducible layout.** The AI interprets the evidence. A compiler places shapes and routes connectors for a given model and set of options. You can review changes to the `.flow` text in version control.
- **Review before sharing.** The compiler checks `.flow` syntax, flags selected structural and semantic risks, and estimates readability on a 1600×900 display. Review business meaning and the rendered diagram with the people involved.

The diagrams document workflows. They do not deploy executable processes.

## Installation

Download the ZIPs and `SHA256SUMS` from [GitHub Releases](https://github.com/mssoftjp/process-model-generator/releases), or install both skills through the Codex marketplace. The marketplace tracks `main`. Use a release archive for a specific version.

- **Business Process Interview** is instruction-only and needs no Node.js, Python, compiler, or external service.
- **Process Model Generator** bundles the pre-built compiler and requires **Node.js >= 18** with no `npm install`. **Python 3** is additionally required only when ingesting BPMN 2.0 XML (`.bpmn`).

| Package | Target Environment | Description |
|---|---|---|
| `process-model-generator-plugin-X.Y.Z.zip` | Codex Plugin (archive) | Plugin manifest, both skills, and the bundled modeling compiler |
| `process-model-generator-skill-X.Y.Z.zip` | Standalone Skill (ChatGPT / Codex) | Modeling skill with `SKILL.md` at the archive root and bundled compiler |
| `business-process-interview-skill-X.Y.Z.zip` | Standalone Skill (ChatGPT / Codex) | Interview guidance and references with `SKILL.md` at the archive root; no runtime dependency |

### Codex Plugin

Add this repository as a Codex marketplace source:

```bash
codex plugin marketplace add mssoftjp/process-model-generator
```

Run `/plugins` in Codex CLI, select **Process Model Generator**, and install it. Start a new Codex session to use the skills.

### ChatGPT Web

If your workspace supports [uploading skills](https://help.openai.com/en/articles/20001066-skills-in-chatgpt), open [Skills](https://chatgpt.com/skills) and choose **Add → Upload from your computer**. Upload each standalone skill ZIP separately. Diagram generation requires an environment that can run the bundled compiler.

### Standalone Skill (Manual Setup)

To install a skill standalone without the plugin wrapper, extract its standalone skill ZIP into a directory named `process-model-generator` or `business-process-interview` in your host's skills location. Each archive includes its own instructions, references, `LICENSE`, and `VERSION`. The plugin and standalone archives contain identical skill files.

- Process Model Generator: [SKILL.md](skills/process-model-generator/SKILL.md) · [agents/openai.yaml](skills/process-model-generator/agents/openai.yaml)
- Business Process Interview: [SKILL.md](skills/business-process-interview/SKILL.md) · [agents/openai.yaml](skills/business-process-interview/agents/openai.yaml)

---

## Quick Start

*The AI examples below use Codex syntax (`$business-process-interview`, `$process-model-generator`). On ChatGPT Web, select or mention the uploaded skill instead.*

### 1. Prepare an interview or reconstruct raw notes

Use `$business-process-interview` in any of four modes:
- **Before a meeting**: build a time-scoped, prioritized question plan.
- **During a meeting**: get one read-aloud question at a time (or wording only).
- **After a meeting**: review notes for gaps and targeted follow-ups.
- **Before diagramming**: reconstruct source-linked relationships directly from a transcript or notes.

**Prepare questions:**

```text
Use $business-process-interview to help me interview the operations team.
We are replacing a system, and there are no particular complaints.
I have 20 minutes and these notes: [paste what is already known].
Help me prepare questions and identify what to confirm later.
```

**Reconstruct work from a transcript or notes before drawing a diagram:**

```text
Use $business-process-interview to reconstruct how this work fits together
before we draw it. What can we establish, and what should we ask next?
[paste transcript or notes]
```

**When information is incomplete**

Keep speaker roles, timestamps, and later corrections in the material you share. Replace sensitive details with consistent aliases.

| Situation | What to expect |
|---|---|
| You ask for a reconstruction | The skill returns supported relationships first and waits for a request to draw. If the goal is unclear, it asks what the interview should enable. |
| Details are missing or contradictory | The brief marks gaps beside the affected steps, retains conflicting passages, and leaves uncertain numbers and responsibilities open. If the notes support only a fragment, it explains where the account stops. |
| You can follow up | When reviewing notes, the skill usually asks one question if the answer would change a decision, route, responsibility, wait, or result. For a one-time or asynchronous check, it can prioritize up to three questions, each asking for one answer. |
| You cannot follow up | Say “No follow-up is possible.” The brief records what remains unknown without asking for more information. |
| You resume later | Supply the previous brief and the new evidence. Ask for changes only to see which steps are affected. A pending proposal stays separate from the last reported practice. |

### 2. Hand off a brief to a diagram

The brief stands on its own without a diagram. When you want a diagram, review and correct the brief with the people involved if possible, then give **the brief and its supporting passages** to `$process-model-generator` (a brief summarizes its sources and does not independently corroborate them).

The generator carries over the original source references, case boundaries, and corrections. If only an organization is known, it leaves the individual operator unspecified. It keeps proposed changes separate from current practice.

```text
Use $process-model-generator to draw the current process from the brief above.
Show only the steps we can support. List unresolved routes beside the diagram.
```

### 3. Generate diagrams with AI

Prompt `$process-model-generator` directly with a business description:

```text
Use $process-model-generator to draw this approval process.
An applicant drafts a request and submits it to a manager for review.
The manager can approve it or return it for correction.
The applicant corrects and resubmits returned requests. Approval ends the process.
```

**Choose a style or output format:**

```text
$process-model-generator -bpmn Show the approval process above with horizontal lanes.
$process-model-generator -jis Show the same process with vertical role columns.
```

- **BPMN** (`-bpmn`) defaults to horizontal lanes. Use it for BPMN XML, inclusive gateways, timers, and boundary events.
- **JIS style** (`-jis`) uses a subset of flowchart symbols inspired by JIS X 0121, with vertical role columns by default. It does not claim full standards conformance. An explicit `orientation` in a `.flow` file takes precedence in either style.
- **SVG** is the default output. Ask for an [editable Excel diagram](#editing-diagrams-in-excel) to move shapes or edit labels.

**When a description is incomplete**

The skill asks only about gaps that change who acts, which path applies, what must finish first, or what counts as done. You can request a draft without follow-up questions. If a supported part has a clear start and result, the skill labels it as a partial draft and lists omitted outcomes beside it. Otherwise it explains the missing link and returns the supported account. Disputed routes stay out of the diagram.

### 4. Use the CLI directly

Run these examples from the repository root with Node.js 18 or later. The [dispatch example](skills/process-model-generator/examples/dispatch-of-goods.flow) is in the repository only. It uses inclusive gateways, so render it in BPMN style.

**Try the repository example as SVG and editable Excel**

```bash
node skills/process-model-generator/scripts/process-model-generator.mjs -bpmn skills/process-model-generator/examples/dispatch-of-goods.flow -o outputs/dispatch.svg --strict
node skills/process-model-generator/scripts/process-model-generator.mjs -bpmn skills/process-model-generator/examples/dispatch-of-goods.flow -o outputs/dispatch.xlsx --strict
```

**Try both styles**

Save the [approval example](#intermediate-representation-flow) as `inputs/flow/process.flow`. From an extracted standalone modeling ZIP, omit the `skills/process-model-generator/` prefix on the script path.

```bash
node skills/process-model-generator/scripts/process-model-generator.mjs inputs/flow/process.flow -bpmn -o outputs/preview/process.svg --strict
node skills/process-model-generator/scripts/process-model-generator.mjs -jis inputs/flow/process.flow -o outputs/preview/process-jis.svg --strict
```

**Render BPMN 2.0 XML with Python 3 installed**

Replace `path/to/diagram.bpmn` with your file. Direct rendering keeps nested scopes together on a detailed sheet.

```bash
node skills/process-model-generator/scripts/process-model-generator.mjs -bpmn path/to/diagram.bpmn -o outputs/complete.svg
```

For an editable, single-scope model, run `python3 skills/process-model-generator/scripts/bpmn2flow.py path/to/diagram.bpmn converted.flow`. Review the conversion report for unsupported elements before relying on the result.

Use `--vertical` for a vertical layout when the input has no orientation, `--emit-normalized` to inspect the model, or `--version` to print the compiler version. See the [advanced reference](skills/process-model-generator/references/dsl-advanced.md) for XML conversion limits and delivery checks with `eval`.

---

## Editing Diagrams in Excel

Ask `$process-model-generator` for an editable Excel diagram or pass an `.xlsx` output path to the CLI. This works with `-bpmn` and `-jis` for `.flow` files, and with `-bpmn` for BPMN XML.

- **Shapes and labels**: Open the **Process** sheet and select any task to move it or edit its text. Task text wraps inside the box; resize the box if longer text no longer fits. The Selection Pane shows each object's role, source ID, and a short caption. Branch captions (`label-edge-…`) and external names (`label-node-…`) are separate text objects—select them together with their shape when moving them as a unit.
- **Connectors and bends**: Arrows are DrawingML connectors referencing their endpoint shapes, with individual connection sites on supported shapes where multiple arrows enter one side. Excel may still adjust angles and bend positions on edit. U-turns and routes exceeding native elbow limits use linked connectors anchored by small, transparent `joint-…` shapes; leave joints in place when moving an endpoint, and check routing (especially return paths) and caption positions afterward.
- **Print layout**: The print area covers the entire diagram. Scaling switches from A4 to A3 below an estimated 70% scale; if A3 would shrink below 60%, it tiles at 75% across multiple pages and looks for page breaks between shapes. Check Print Preview for split labels, split arrows, or small text—especially for wide diagrams or A4-only printers—and extend the print area if you move objects outside the original diagram.
- **Caveats**: Each run writes a new workbook and overwrites the destination if it already exists, so save manual edits under a different filename. Excel edits do not update the `.flow` source. The workbook simplifies some BPMN markers and omits crossing bridges. Some preview apps also omit connectors. Generate the SVG for visual review.

---

## Intermediate Representation (`.flow`)

Under the hood, the tool uses a lightweight textual DSL (`.flow`) between LLM extraction and the deterministic rendering engine. You can inspect, diff, and edit it directly.

```flow
flow approval_request[Approval request]

pool internal[Company]
lane Applicant
  start s[Request started]
  task draft[Draft request]
  task submit[Submit request]
  task revise[Correct request]
lane Manager
  task check[Review request]
  xor review[Approve request?]
  end done[Approved]

s -> draft
draft -> submit
submit -> check
check -> review
review -> done: Approved
review -> revise: Revision required
revise ->> submit
```

### Core Syntax

| Syntax | Semantics |
|---|---|
| `->` | Sequence Flow |
| `=>` | Primary Path Sequence Flow (visual emphasis; not a BPMN Default Flow) |
| `->>` | Loop Return Sequence Flow (layout hint on a cycle; does not reverse arrow direction) |
| `->/` | BPMN Default Sequence Flow (slashed start point) |
| `->?` | Sequence Flow with Inferred Relationship (provisional mark) |
| `~>` | Message Flow across pools |
| `-.->` | Data Association |
| `-.-` | Undirected Association |
| `..>` | Directed Association |
| `<..>` | Bidirectional Association |
| `and` / `xor` / `or` | Explicit Parallel / Exclusive / Inclusive Gateway |
| `orientation vertical` | Role columns with top-to-bottom flow (the default for JIS style). BPMN defaults to `orientation horizontal`. |

**BPMN-only example with a boundary timer**

```flow
lane Intake
  start(message) s[Request received]
  task(user,loop) review[Review request]
  boundary(timer) timeout[Deadline reached] @review
  mid(message,throw) ping[Send notice]
  end e[Notice sent]
  end expired[Review expired]
s -> review
review -> ping
ping -> e
timeout -> expired
```

Orientation (`orientation vertical`) is presentation-only and does not change underlying topology, main paths, or return edges. Both horizontal and vertical layouts share the same normalization, placement, and routing pipeline. Vertical orientation works well for long timelines in reports or narrow screens.

See [SKILL.md](skills/process-model-generator/SKILL.md) for common authoring rules and [references/dsl-advanced.md](skills/process-model-generator/references/dsl-advanced.md) for advanced syntax, conditions (`[if ...]`), and BPMN XML conversion details.

---

## Diagnostics and BPMN Scope

The compiler reports syntax errors, selected structural and semantic risks, and readability metrics against a 1600×900 display budget. `W-` denotes warnings, `E-` denotes errors (`--strict` promotes selected warnings to errors), and `N-` denotes informational notices.

| Code | Example check |
|---|---|
| `E-004` / `E-007` | Unsupported self-loop or unrecognized statement (write one declaration or edge per line) |
| `E-102` / `E-103` / `E-104` / `E-106` | Missing declaration or conflicting labels for the same ID |
| `W-207` / `E-207` | Invalid Message Flow endpoint (promoted to error under `--strict`) |
| `W-235` / `W-236` | Missing incoming reply or unresolved one-way message |
| `W-238` / `W-239` | Indistinguishable outcomes or synchronization issues after a choice or parallel split |
| `E-317` / `E-318` | Malformed guard condition or invalid event alternatives |
| `W-440` | Fit-to-screen text is too small; view the complete SVG at native size |
| `W-441` | Fit-to-screen lane axis is unreadable; native-size scrolling and zoom remain available in strict mode |
| `N-440` | Scaled text, lane, time-axis, and crossing-hop summary |

The supported subset covers common Process / Collaboration notation: pools and lanes, events, gateways, activities, collapsed subprocesses, data and artifacts, and sequence, message, data, and association flows. It does not claim full BPMN Process Modeling Conformance and does not support execution semantics, nested expanded subprocess layout in `.flow`, Choreography / Conversation diagrams, manual BPMN DI coordinates, or vendor-specific extensions.

Data associations follow data direction: `task -.-> doc` writes an artifact and `doc -.-> task` reads it (the same applies to `store`). Cross-pool delivery uses a payload-labeled message flow (`~>`) between send and receive activities, with a separate receiving-side artifact when the received item is retained.

See [references/dsl-advanced.md](skills/process-model-generator/references/dsl-advanced.md) for more diagnostics, supported constructs, and delivery evaluation rules. A successful compile proves neither business correctness nor delivery readiness; generated outputs still require semantic and visual review.

---

## Development and Testing

Install development dependencies to run tests or rebuild the bundled compiler. After editing [src/](src/), run `npm run build`. The test suite checks that the bundle matches the source.

Developer documentation is indexed in [docs/README.md](docs/README.md). Routing, port, measurement, and SVG invariants are documented in [docs/architecture/style-spec.md](docs/architecture/style-spec.md). The canonical Codex plugin manifest is [.codex-plugin/plugin.json](.codex-plugin/plugin.json).

```bash
npm install
npm run build
npm test
```

## Versioning and Release

[VERSION](VERSION) at the repository root is the single source of truth. `package.json`, `package-lock.json`, and `.codex-plugin/plugin.json` are mechanically synchronized.

Check current version and synchronization status:

```bash
npm run version:show
npm run version:check
```

Choose **one** version target. Each command updates version files, rebuilds the compiler, runs the tests, and generates ZIPs plus `SHA256SUMS` in `dist/`.

```bash
npm run release:prepare -- patch
npm run release:prepare -- minor
npm run release:prepare -- 0.4.0-rc.1
```

Review diffs and generated artifacts, commit, and push the `vX.Y.Z` tag. GitHub Actions verifies tag consistency with `VERSION` and publishes the release assets. To re-package ZIPs for the current version without bumping:

```bash
npm run release:package
```

### Repository Structure

```text
.
├── .agents/
│   └── plugins/
│       └── marketplace.json
├── .codex-plugin/
│   └── plugin.json
├── skills/
│   ├── business-process-interview/
│   │   ├── SKILL.md
│   │   ├── agents/
│   │   └── references/
│   └── process-model-generator/
│       ├── SKILL.md
│       ├── agents/
│       ├── assets/
│       ├── examples/
│       ├── references/
│       └── scripts/
├── docs/
│   ├── README.md
│   ├── architecture/
│   ├── history/
│   ├── reference/
│   └── validation/
├── scripts/
│   ├── build.mjs
│   ├── check-public-tree.mjs
│   └── release.mjs
├── src/
├── test/
├── VERSION
├── package.json
├── LICENSE
└── README.md
```

Keep transcripts and working notes in the ignored `inputs/` or `scratch/` directories. Check `git status` before sharing changes. Git ignore rules do not protect files that are already tracked.

## License

[MIT License](LICENSE). `package.json` sets `"private": true` to prevent unintended publishing to the public npm registry.

Developed by Musashino Software.
