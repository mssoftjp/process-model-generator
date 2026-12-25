# Process Model Generator

A ChatGPT / Codex plugin with two skills. Guide business interviews, then generate BPMN or JIS-style swimlane diagrams as SVG or editable Excel workbooks from descriptions, notes, or BPMN XML. Each skill is also available separately.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)

## Example Output

The same [dispatch-of-goods workflow](skills/process-model-generator/examples/dispatch-of-goods.flow), with three lanes and parallel, exclusive, and inclusive gateways, rendered in both orientations by the bundled compiler.

### Horizontal

![Horizontal dispatch-of-goods swimlane diagram](skills/process-model-generator/assets/dispatch-of-goods-horizontal.png)

### Vertical

<img src="skills/process-model-generator/assets/dispatch-of-goods-vertical.png" alt="Vertical dispatch-of-goods swimlane diagram" width="700">

> **Why Process Model Generator?**
> LLM-generated diagrams (such as raw Mermaid or direct image generation) frequently suffer from tangled lines, illegible crossings, and broken business logic (such as missing responsibility boundaries or distorted decision conditions).
> Process Model Generator separates those concerns: **the LLM extracts the logical structure** (who does what, under what conditions, and with what artifacts), while **a deterministic compiler calculates layout geometry and routing**. The result is reproducible, and remaining semantic or readability risks are reported for review.

The canonical plugin manifest is [.codex-plugin/plugin.json](.codex-plugin/plugin.json). [Process Model Generator](skills/process-model-generator/SKILL.md) owns modeling and rendering; [Business Process Interview](skills/business-process-interview/SKILL.md) supports interview preparation and follow-up without requiring a diagram. [src/](src/) and the root [scripts/](scripts/) directory contain development and release tooling.

## Key Features

- **Interview Support**: Helps novice interviewers prepare questions, interpret incomplete or conflicting answers, and identify follow-up evidence for documentation, handover, system replacement, or improvement. Responds in the user's language; a complaint or known industry is not required.
- **Natural Language to Diagrams**: Organizes participants (pools & lanes), handoffs, decision branches, and artifacts from plain-text business descriptions into swimlane SVGs with compiler diagnostics.
- **Deterministic, Reproducible Layout**: No random seeds or LLM coordinate guessing. The compiler computes node placement, collision avoidance, and line routing deterministically.
- **BPMN 2.0 XML Ingestion**: Mechanically converts existing BPMN 2.0 XML into editable models with source attribution.
- **Three-Layer Quality Checks**: Checks syntax, reports selected structural and semantic risks (such as gateway and message integrity), and measures visual readability on a standard 1600×900 canvas.
- **Git-Friendly Text Intermediate Format**: Uses a lightweight text format (`.flow`) under the hood, making version control, diff reviews, and manual fine-tuning straightforward.

*Note: This tool is not an execution engine for deploying executable BPMN to Camunda, nor is it a general-purpose image editor.*

---

## Quick Start

After [installing](#installation) the plugin or standalone skill, prompt the agent with business context in natural language.

### Using with AI (Codex / ChatGPT)

```text
Using $process-model-generator, create a grounded swimlane diagram from this business workflow:

Workflow:
- An applicant drafts an approval request and submits it to their manager.
- If approved, the request completes. If rejected, the request closes.
```

The AI extracts the logical structure, converts it to the internal intermediate representation (`.flow`), and generates an SVG with compiler diagnostics.

### Choose a diagram style

Use the same skill with a style flag, followed by your business description:

```text
$process-model-generator -bpmn Show how a rejected invoice returns for review.
$process-model-generator -jis Show the same process with vertical role columns.
```

BPMN is the default. JIS style uses a practical subset of flowchart symbols inspired by JIS X 0121, with roles across the top and work progressing downward. An explicit `orientation` in the input takes precedence. JIS style is a presentation choice, with no claim of full standards conformance. Use BPMN for complete XML and for unsupported constructs such as inclusive joins, timers and boundary events.

### Using the CLI

Render a `.flow` file with the compiler bundled in the repository:

```bash
node skills/process-model-generator/scripts/process-model-generator.mjs inputs/flow/process.flow -bpmn -o outputs/preview/process.svg --strict
node skills/process-model-generator/scripts/process-model-generator.mjs -jis inputs/flow/process.flow -o outputs/preview/process-jis.svg --strict
```

### Editing a diagram in Excel

Ask the skill for an editable Excel diagram or give the CLI an `.xlsx` output filename. For example, run this from the repository root.

```bash
node skills/process-model-generator/scripts/process-model-generator.mjs -bpmn skills/process-model-generator/examples/dispatch-of-goods.flow -o outputs/dispatch.xlsx --strict
```

Open the **Process** sheet. Select a task to move it or edit its text. The Selection Pane shows the object role, source ID and a short caption from the original diagram. Task text wraps inside the box. Resize the box if a longer replacement no longer fits. Arrows are DrawingML connectors with references to the endpoint shapes. Branch captions (`label-edge-…`) and external names (`label-node-…`) are separate text objects. Select them together with the shape when moving them as a unit. After moving a shape, check the routing, especially on return paths, and reposition the captions if needed.

If moving a task also moves arrows belonging to a neighboring decision in an older export, regenerate from the source with the updated compiler under a new filename. Reopening the old file does not repair its connections. Where several arrows enter one side, the exporter adds individual connection sites to supported shapes. Excel can still change line angles and bend positions. U-turns and routes that exceed the native elbow limits use linked connectors. Their small, transparent `joint-…` shapes keep intermediate bends in place. Leave the joints in place when moving an endpoint.

The print area includes the entire diagram. The exporter switches from A4 to A3 below an estimated 70% scale. If even A3 would shrink the diagram below 60%, it uses 75% across multiple pages and looks for page breaks between shapes. Check for split labels and arrows at page boundaries. Check Print Preview before sharing, especially for wide diagrams or A4-only printers. If labels look small, try vertical lanes or adjust the paper size and scaling in Excel. Extend the print area if you move objects beyond the original diagram.

The same output extension works with `-jis` for `.flow` files and with `-bpmn` for BPMN XML. The compiler creates a new workbook each time and replaces the destination if it already exists. Save manual edits under a different name. Excel edits do not update the source. For exact BPMN symbols, crossing bridges or delivery review, also generate the SVG. The workbook simplifies specialized markers and preview apps may omit connectors.

### Preparing or following up on an interview

```text
Use $business-process-interview to help me interview the operations team.
We are replacing a system, and there are no particular complaints.
I have 20 minutes and these notes: [paste what is already known].
Help me prepare questions and identify what to confirm later.
```

The skill can prepare a question plan, suggest the next question during a meeting, or review notes for gaps afterward. It defaults to coaching the interviewer. If the mode is unclear, it asks how to proceed. It distinguishes reported practice, assumptions, conflicts, and proposed changes, and leaves unanswered questions visible.

For improvement work, it develops conditional cause hypotheses and improvement candidates with evidence and next checks. For replacement work, it identifies outcomes to preserve and acceptance-check candidates. It does not assume that current manual steps must become new software features. The resulting brief can be handed to the modeling skill when a diagram is requested; neither skill requires the other for standalone use.

See the [interview design cases](docs/validation/interview-skill-scenarios.md) and [release validation](docs/validation/interview-skill-release.md) for synthetic test evidence and its limits. This is interview assistance, not proof that an organization's process or a proposed cause is correct.

---

## Installation

Each release provides three distribution ZIP packages. The plugin and modeling skill bundle the pre-built compiler, which requires Node.js >= 18 but no `npm install`. The interview skill is instruction-only and needs no Node.js, Python, compiler, or external service. Package integrity can be verified with `SHA256SUMS`.

| Package | Target Environment | Description |
|---|---|---|
| `process-model-generator-plugin-X.Y.Z.zip` | Codex Plugin | Includes the manifest, both skills, and the modeling compiler |
| `process-model-generator-skill-X.Y.Z.zip` | ChatGPT Skill | Standalone skill package with `SKILL.md` at the zip root for **Skills → Create → Upload skill** |
| `business-process-interview-skill-X.Y.Z.zip` | Standalone Skill | Interview guidance and its reference with `SKILL.md` at the zip root; no runtime dependency |

### Codex Plugin

Add this GitHub repository as a Codex marketplace source:

```bash
codex plugin marketplace add mssoftjp/process-model-generator
```

Then run `/plugins` in Codex CLI, select **Process Model Generator**, and install it. Start a new Codex session before using the bundled skills.

### Standalone Skill

To use a skill standalone without the plugin wrapper, extract its skill ZIP into a directory named `process-model-generator` or `business-process-interview` in your host's skills location. Each archive includes its own instructions, references, license, and release version. The plugin and standalone interview packages contain identical skill files.

Skill metadata is in [agents/openai.yaml](skills/process-model-generator/agents/openai.yaml), and detailed decision procedures are defined in [SKILL.md](skills/process-model-generator/SKILL.md).

### ChatGPT Web

For individual use on ChatGPT Web:
1. Navigate to [Skills](https://chatgpt.com/skills).
2. Click **Create → Upload skill**.
3. Upload the desired standalone skill ZIP, rather than the plugin ZIP.

---

## Internal Intermediate Representation (.flow)

The tool uses a lightweight textual DSL (`.flow`) as an intermediate representation between LLM understanding and the deterministic rendering engine. It can also be inspected and edited directly.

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
| `=>` | Primary Path Sequence Flow (rhetorical emphasis; not a BPMN Default Flow) |
| `->>` | Loop Return Sequence Flow (rhetorical layout hint; does not reverse arrow direction) |
| `->/` | BPMN Default Sequence Flow (slashed start point) |
| `->?` | Sequence Flow with Inferred Relationship (provisional mark) |
| `~>` | Message Flow across pools |
| `-.->` | Data Association |
| `-.-` | Undirected Association |
| `..>` | Directed Association |
| `<..>` | Bidirectional Association |
| `and` / `xor` | Explicit Parallel / Exclusive Gateway |
| `orientation vertical` | Vertical diagram orientation (vertical lane bands, top-to-bottom time axis; default: `horizontal`) |

Events and boundary event example:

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

Orientation (`orientation vertical`) is rhetorical, similar to `=>`, and does not alter underlying semantics (topology, main path, or return edges). Both horizontal and vertical layouts share the same normalization, tabular placement, and routing planning algorithms, tested against identical fuzz-oracles (`O-*`). Vertical orientation suits long timelines targeted for vertical media (e.g., reports, mobile screens).

Detailed authoring rules and syntax reference are in [SKILL.md](skills/process-model-generator/SKILL.md).

---

## Diagnostics and BPMN Scope

The compiler reports DSL errors, selected structural and semantic risks, and visual readability against a 1600×900 display budget. `W-` denotes warnings, `E-` denotes errors in `--strict` mode, and `N-` denotes informational notices.

| Code | Example check |
|---|---|
| `E-004` / `E-007` | Unsupported self-loop or unreadable statement. Write one edge per line. |
| `E-102` / `E-103` / `E-104` / `E-106` | Missing declaration or conflicting labels for the same ID |
| `W-207` | Invalid Message Flow endpoint |
| `W-235` / `W-236` | Missing incoming reply or unresolved one-way message |
| `W-238` / `W-239` | Check indistinguishable outcomes and synchronization after a choice or parallel split |
| `E-317` / `E-318` | Malformed guard or invalid event alternatives |
| `W-440` | Fit-to-screen text is too small; use the complete SVG at native size |
| `W-441` | Fit-to-screen lane axis is unreadable; scrolling and zoom remain available in strict mode |
| `N-440` | Scaled text, lane, time-axis, and crossing-hop summary |

The supported subset covers common Process / Collaboration notation: pools and lanes, events, gateways, activities, collapsed subprocesses, data and artifacts, and sequence, message, data, and association flows. It does not claim full BPMN Process Modeling Conformance and does not provide execution semantics, nested expanded subprocess layout, Choreography / Conversation diagrams, manual BPMN DI coordinates, or vendor-specific extensions.

Data associations follow data direction: `task -.-> doc` writes an artifact and `doc -.-> task` reads it; the same rule applies to `store`. Cross-pool delivery uses a payload-labeled message flow between send and receive activities, with a separate receiving-side artifact when the received item is retained.

See the [advanced DSL reference](skills/process-model-generator/references/dsl-advanced.md) for the complete diagnostic list, supported constructs, and BPMN XML conversion behavior. A successful compile proves neither business correctness nor delivery readiness; generated SVGs still require semantic and visual review.

---

## Development and Testing

Dependencies only need to be installed when modifying TypeScript source files. Rebuild the bundled compiler after source changes. `npm test` also verifies that the bundled compiler matches the TypeScript source.

Developer documentation is indexed in [docs/README.md](docs/README.md). Routing, port, measurement, and SVG invariants are documented in the [process diagram style specification](docs/architecture/style-spec.md).

```bash
npm install
npm run build
npm test
```

## Versioning and Release

[VERSION](VERSION) at the repository root is the single source of truth. `package.json`, `package-lock.json`, and plugin manifests are mechanically synchronized.

Check current version and synchronization status:

```bash
npm run version:show
npm run version:check
```

Prepare a release candidate (bumps version, rebuilds JS bundle, runs full test suite, and generates release ZIPs and `SHA256SUMS` in `dist/`):

```bash
npm run release:prepare -- patch
npm run release:prepare -- minor
npm run release:prepare -- 0.2.0-rc.1
```

Review diffs and generated artifacts, commit, and push the `vX.Y.Z` tag. GitHub Actions will verify tag consistency with `VERSION` and publish the release assets. To re-package ZIPs for an existing version without bumping:

```bash
npm run release:package
```

Public distribution structure:

```text
.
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
│       ├── references/
│       └── scripts/
├── docs/
│   ├── README.md
│   ├── architecture/
│   ├── history/
│   ├── reference/
│   └── validation/
├── VERSION
├── scripts/
│   ├── build.mjs
│   ├── check-public-tree.mjs
│   └── release.mjs
├── src/
├── test/
├── package.json
├── LICENSE
└── README.md
```

Generated outputs, dependencies, caches, and secrets are excluded by `.gitignore`. Machine-local design notes, fixtures, and working inputs can be excluded with `.git/info/exclude` without weakening the public repository policy.

## License

[MIT License](LICENSE). `package.json` specifies `"private": true` to prevent unintended publishing to the public npm registry.

Developed by Musashino Software.
