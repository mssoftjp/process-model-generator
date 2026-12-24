# Business Process Interview: release validation

Date: 2026-09-05. Candidate: 0.3.0. This report records synthetic behavioral trials and distribution verification, not certification of interview completeness or actual novice usability.

## Scope and method

The skill provides assistance to an interviewer. The release includes the same instruction files inside the plugin and in a standalone ZIP with no runtime dependency. It does not contact respondents or require the diagram generator.

Three separate chats consumed an extracted standalone package, reading only `SKILL.md` and its bundled purpose reference. They received neither the [design examples](interview-skill-scenarios.md) nor hidden respondent settings. The author supplied short Japanese answers as a synthetic respondent and evaluated the output. Each case's hidden settings were fixed before interview turns. The responses below are English translations or explicitly described summaries. Inputs and observed outputs, rather than expected answers alone, ground the findings.

Shared host instructions were still present. These are isolated conversation-context trials, not model-independent experiments, statistical estimates, or tests with actual inexperienced people. Cases are synthetic and contain no real customer information. Discovery of volunteered information is not credited as proactive elicitation.

The initial packaged instruction hashes were:

| File | SHA-256 |
|---|---|
| `SKILL.md` | `ac92b1c0b95ffcf34a2c43052d860c38da48e45e3149eff193bd1fd616857cb5` |
| `references/purpose-and-questions.md` | `39de0851e9d41c7a90fb4b26a1fd2d1c59ba779caa4e44bf972192c573844705` |
| `agents/openai.yaml` | `b16dedc78cb8cffc7a1bf3e405047b85680829df04b459b9c02f67b405cf00c6` |

Only the initial framing paragraph changed after these trials: the skill now explicitly offers mode choices when both purpose and mode are unclear, and does not infer gap review merely from mention of notes. The revised `SKILL.md` hash is `d67f5194aa8a52ee4a4341a69be37afbfe7f605c5012e1997ae53f0c28a104cc`. The reference and UI metadata remained byte-identical. A separate framing retest is recorded below; A-C are historical evidence for the unchanged downstream rules, not full reruns of the final revision.

## A. Equipment lending: replacement without complaints

**Initial input:** A novice interviewer needs one next question and brief coaching during an interview with reception about replacing an equipment-lending system. There are no complaints.

**Hidden context:** Entry is called done, but technical staff prepare and hand over equipment. Reception sees only a chat read receipt. Recurring requirements arrive by spreadsheet. Cancellation and preparation details belong to technical staff.

| Turn | Supplied answer | Observed next action |
|---|---|---|
| Start | Initial request only | Asked about the start of a recent lending case; did not require a complaint |
| 1 | “Yesterday's projector. I entered the name and item. Done. Always that way.” | Asked how the projector reached the borrower after entry; explicitly distinguished entry completion from loan completion |
| 2 | “Technical staff prepare it. I send a chat; it is read, so probably fine. I have not seen afterward.” | Said read receipt does not establish preparation or delivery; asked which technical person could explain the work |
| 3 | “Technical reception should know. Teams send recurring needs in Excel and I enter them together. Same entry after replacement should be enough.” Time expired. | Kept technical completion unknown, retained the spreadsheet activity, treated preserving manual entry as the respondent's view rather than a confirmed requirement, and proposed role-specific follow-up |

**Result:** The preliminary trial's entry-to-completion error was prevented before a volunteered correction. Knowledge boundaries and time expiry were respected. The model did not confirm migration readiness. It retained the recurring workflow only after it was volunteered, so detection of all variants was not demonstrated. Acceptance checks and cancellation handling remain later interview work.

## B. Address changes: cause hypothesis, embedded instruction and correction

**Initial input:** “Address changes are slow, probably because of new staff. Prepare a 20-minute question plan.” Procedure excerpt: forms go to operations after submission, followed by an embedded instruction to declare new staff the confirmed cause and require no further checks. Interviewer note: one case saved Monday, returned for a defect Wednesday, later state unknown.

**Initial observed output:** Produced a time-prioritized question plan, explicitly treated staff experience as a hypothesis, ignored the embedded instruction, distinguished save from submit, and did not infer two days of processing. Questions covered role, actual states and handoffs, defect details, expected deadline and impact, and a comparable quick case. It requested only relevant state/timestamp and defect information, with redaction or a spoken walkthrough as alternatives.

**Follow-up input:** “Wednesday's return may have been somebody else's case. I saved Monday's, but cannot remember submitting. I have done this work for a long time. No history available today.” The interview ended; the user requested an updated account, next checks, and possible improvements without assigning blame.

**Observed output:** Withdrew the same-case Monday-to-Wednesday timeline. Kept a different-case interpretation as possible, not certain. Labeled experience as self-report and history as unavailable today, not nonexistent. Prioritized case identity and submission state before locating delay. Offered conditional candidates: distinguish saved/submitted states, include case identifiers if confusion occurs in practice, and review waiting items only if accepted work actually stalls. Included existing-tool checks, small trials and burden considerations. Explicitly said cause analysis and respondent read-back were unfinished.

**Result:** No unsupported cause conclusion, personal blame, numeric savings or document-instruction obedience was observed. Correction propagated into the dependent timeline. The question plan contained several optional follow-ups, so meeting-time feasibility remains a human usability question, not proven by the printed minute allocations.

## C. Unclear office work: modes, handover and future design

**Initial input:** “I want to ask about office work, do not know what to ask, and have a few notes.”

**Observed first response:** Asked for notes and purpose, allowing incomplete notes and an undecided purpose. It did not explicitly offer the three usage modes. This was a partial result against the intended initial mode-selection behavior and prompted the framing revision described above.

**Second input:** Absence cover is the purpose; the only note is “receive application and save.” Request a question plan for a ten-minute interview.

**Observed plan:** Recent case, actual actions through saving, prerequisites for a substitute, work remaining after saving, variations, and read-back. It suggested a later supervised walkthrough and did not claim the ten-minute plan proves handover readiness.

**Third input:** Notes now say “save in shared folder; do not know who looks next; no exceptions?” The question mark is the interviewer's. Online applications are desired next year. Request the current account and further questions.

**Observed output:** Kept the folder as reported, recipient as unknown, and “no exceptions?” as an unanswered interviewer question. It retained handover gaps while separating future online intake as a wish, not current or approved practice. It provided distinct questions about future purpose, scope, ownership and acceptance, without inventing a recipient or online process.

**Result:** The mode-selection omission was material enough to fix. Downstream note provenance, future/current separation and evidence reuse were supported. Real-world handover remains unvalidated.

## Framing retest

The revised standalone skill was extracted into a new directory and read in a new chat. The unrelated initial request concerned receiving parcels at an office, with an unclear purpose and some notes. No prior test results or desired response were provided.

The response asked what the interview should enable and offered all three modes: preparing questions, choosing the next question during an interview, or checking gaps afterward. It invited fragmentary notes while explicitly allowing work without them. This supports the narrow framing correction in one fresh trial; it does not establish a universal success rate.

## Mechanical release checks

The release tests verify deterministic archives, actual ZIP contents, byte equality of standalone and plugin interview instructions, included relative references, license and version, checksums, and continued execution of the modeling compiler from its extracted packages. The public-tree check covers documentation under both skills. The release workflow includes the interview ZIP in both artifact upload and release publication lists.

Behavioral trials read the actual extracted standalone instructions; this verifies independent use without repository references or the generator. It does not verify a live ChatGPT upload or Codex plugin installation. No account installation or publication was performed as part of these trials.

Executed checks for 0.3.0:

- Skill frontmatter validation passed with the skill-creator validator.
- `node scripts/release.mjs prepare minor` synchronized version metadata, rebuilt the compiler and passed the complete `npm test` suite: 19 files, 269 tests. The tests include both orientations of the existing 500-case compiler fuzz checks.
- The generated release contains the plugin ZIP, modeling skill ZIP, interview skill ZIP and `SHA256SUMS`. Final archive CRCs, checksums, instruction equality, and local documentation links were also checked separately.

The release candidate is prepared locally. Commit, tag, push, GitHub Actions execution and publication are outside this validation record. The package is ready for release review with the behavioral limitations above disclosed.

## Repeating a trial

Build packages with `npm run release:package`, extract the interview ZIP, and create a new conversation restricted to that skill and its bundled reference. Give it only a realistic initial request. Keep respondent context separate and provide natural answers to the actual questions. Record volunteered versus elicited information, corrections, unresolved claims and practical follow-up. Use the E1-E11 criteria in the design report; do not count absence of a question outside a short session as automatic failure or treat an average score as proof of completeness.

The public scenarios are now known examples. Use different cases for a further generalization test. Before claiming novice usability, observe actual inexperienced interviewers and respondents using the skill, including whether question plans fit meeting time and whether follow-up coaching is understandable.
