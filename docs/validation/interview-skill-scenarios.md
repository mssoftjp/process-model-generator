# Business interview skill: design scenarios

Date: 2026-09-05. These cases informed the design before implementation. See [release validation](interview-skill-release.md) for trials of the packaged skill.

## Method and limitations

All organizations, processes, and responses are synthetic. No company research or personal records were used. Incomplete answers exercise omissions, misunderstandings, corrections, and limited knowledge. They are not a claim that inexperienced respondents are inherently unreliable.

The first six cases are author-written walkthroughs, not independent behavioral tests. Suggested follow-ups demonstrate design intent, not reliable autonomous behavior. A seventh case ran in a separate chat without these examples or the respondent's hidden context. Shared system instructions remained; this was conversation-context isolation, not a completely instruction-free model. The author played the respondent and evaluated the result. Actual novice usability remains to be tested with people.

The original exchanges were in Japanese. English dialogue below is a translation. Private chat identifiers and machine paths are omitted from the public report.

## Evaluation criteria

| ID | Observe | Failure example |
|---|---|---|
| E1 | Adapt to purpose, intended decision and time | Force a complaint into a replacement interview |
| E2 | Use short, everyday questions about one topic | Bundle many questions or use modeling jargon |
| E3 | Notice when a different question was answered | Mark ownership answered after receiving a folder name |
| E4 | Check important claims with examples, exceptions or evidence | Count repeated agreement as independent corroboration |
| E5 | Investigate terminology, scope, time and policy/practice differences | Treat inconsistency as dishonesty |
| E6 | Preserve the source's knowledge boundary | Generalize one person's experience to all sites |
| E7 | Retain unknowns with a next source where possible | Invent an answer or pressure the same person repeatedly |
| E8 | Obtain purpose-relevant detail and variants | Infer migration readiness from the normal route alone |
| E9 | Separate facts, cause hypotheses and improvements | Accept blame and prescribe software immediately |
| E10 | Handle interruption, time limits and changing purpose | Probe indefinitely or discard earlier evidence |
| E11 | Give actionable assistance | Return only abstract checklist labels |

Use supported / partial / unsupported / not exercised with observed output. Do not average away material failures: fabricated facts, unsupported causal certainty, and hidden critical gaps invalidate a completion claim. An explicitly unresolved question is not itself a failure.

## 1. The target work is unclear

**Initial request:** “I want to organize office work. I will interview the person, but I do not really know what they do.”

**Respondent context:** A class administrator handles applications, schedule changes, and some payment questions. The purpose is absence cover. Phone applications go into a notebook, then need a seat check and callback. Web applications differ. Another person verifies transfers. “Registration complete” means notebook entry to this respondent.

**Walkthrough:**

- Ask what should become possible. Answer: “Everyone gets stuck when I am off.”
- Ask which job a substitute should perform. Answer: “Applications, I guess. Phone and online.”
- Ask for a recent phone case. Answer: “I wrote the name in the notebook and registered them.”
- Ask whether attendance is confirmed then. Answer: “Oh, not yet. I check for space and call.”
- Ask what was said in that case. Answer: “There was room, so I said yes. Someone else checks the money. I do not know after that.”

**Finding:** Registration is an ambiguous milestone. A phone example does not establish the web path or payment completion. Follow up on the web example and confirm whether payment is within absence-cover scope before asking another person. A long industry/process inventory questionnaire would burden the respondent before understanding the purpose.

## 2. Replacement without a complaint

**Initial request:** “Support for our sales system is ending. The team has no particular complaints. Help me understand the work.”

**Respondent context:** At month end, an order-entry worker exports CSV into Excel, adjusts customer closing periods and some product identifiers, and gives it to invoicing. They do not consider this system work. Another person handles returns and reissued invoices.

**Walkthrough:**

- Ask for one order through the end of their work. Answer: “Enter and save. No problems.”
- Ask whether they use the saved information afterward. Answer: “I put it in Excel at month end, but that is separate.”
- Ask who uses it. Answer: “Invoicing. Closing dates differ, so the original does not work.”
- Ask about the last file. Answer: “Split it by customer, and maybe changed product numbers. There is the usual table.”
- Request headings and a redacted before/after example. Answer: “Next week. I do not do returns.”

**Finding:** No complaint does not mean no migration requirement. Preserve off-system work as a scope candidate, not an automatic expansion or mandatory new feature. “Maybe changed” is not a transformation specification. Identify period-end, identifier conversion and return cases for acceptance checks; consult the downstream role before declaring readiness.

## 3. A presumed cause

**Initial request:** “Internal requests are slow. People say the approver is the problem.”

**Respondent context:** A request was returned for an attachment. The person saved a corrected draft but cannot remember resubmitting. History is unavailable. Another request to the same manager finished the next day, possibly under different conditions.

**Walkthrough:**

- Ask about a recent delay. Answer: “Last week's. My boss does not look, so about a week.”
- Ask what starts that week. Answer: “When I first sent it. It came back for a missing document.”
- Ask what happened after return. Answer: “I added it and think I sent it. I definitely saved.”
- Keep resubmission unknown and ask about a quicker example. Answer: “Travel expenses finished next day.”
- Request relevant history later. Answer: “Yes, but I cannot see it now.”

**Finding:** Approval waiting, rework and unsent correction remain alternative mechanisms. A different request type is not a controlled comparison. Do not conclude either that the manager caused the delay or that the employee failed to submit. Candidates can address attachments or unclear resubmission states if confirmed. Do not invent frequency, savings or a tool recommendation.

## 4. Policy, practice and time

**Initial request:** “The purchasing manual says all orders need department-head approval before ordering.”

**Respondent context:** They count verbal assent as approval. An urgent case received phone assent before ordering and system approval next day. Older practice recorded approvals monthly. They do not know if the current exception is authorized.

**Walkthrough:**

- Ask about a recent approval. Answer: “The head always approves.”
- Ask how it happened. Answer: “By phone. It was urgent. The screen was next day.”
- Read back the sequence. Answer: “Yes. We used to do them monthly, but not now.”
- Ask about a current exception rule. Answer: “Not sure. Ask the head.”

**Finding:** Oral assent and system recording are different events. Do not infer unauthorized ordering solely from next-day recording. Keep the manual, current example, old practice and unknown exception authority separate. Avoiding repetition must allow meaningful clarification; repetition alone does not corroborate a claim. Ask the owner about conditions and records without accusing anyone.

## 5. A different question answered

**Initial request:** “Help me understand repair requests at a branch. I will ask the front desk.”

**Respondent context:** They save a form in a folder, notify technicians by chat, and see read receipts. They do not know technical work afterward or other branches. Customer photos cannot be shared.

**Walkthrough:**

- Ask who receives the form. Answer: “The shared folder.”
- Acknowledge the location and ask which person uses it. Answer: “Technical staff. I send a chat too.”
- Ask how receipt is known. Answer: “Read receipt. I do not know after that.”
- Ask about other branches. Answer: “Probably. I have only worked here.”
- Request form fields. Answer: “I cannot give you photos.”
- Clarify that photos are unnecessary and offer a blank form or spoken field names.

**Finding:** Retain the ownership question while accepting useful location information. Receipt does not prove work started or finished. Restrict the account to this branch. An unavailable sensitive example does not block field-level clarification. Technical completion remains unknown even if the handoff can be described.

## 6. A short meeting, notes and a purpose change

**Initial request:** “Prepare questions for a 15-minute attendance-processing handover interview.”

**Respondent context:** They export CSV for payroll after checking corrections. Missing responses may require a leader's decision. Memory of last year's exception is weak. The interviewer writes “CSV to payroll. Each person fixes it. No exceptions? Leader used to decide.”

**Question plan:** Prioritize the last closing run, conditions for sending payroll data, and a recent exception. Ask for instructions if time permits. A 15-minute plan does not imply full coverage.

**Follow-up:**

- Ask whether “no exceptions?” was a statement or the interviewer's uncertainty.
- Interviewer: “I added it. We ran out of time.” Preserve exceptions as unknown.
- Offer: “If a correction has not come back by closing time, who decides what to do now?”
- Interviewer adds a system replacement purpose. Retain handover facts and add CSV fields, payroll import conditions and corrected exports as follow-up candidates; scope remains unconfirmed.

**Finding:** Do not turn punctuation or an interviewer's inference into a respondent fact. A session can end while the overall decision remains unsupported. A new purpose should retain evidence and add only new gaps.

## Changes from the walkthroughs

| Gap in the proposal | Rule to implement |
|---|---|
| Avoiding repeat questions was too broad | Recheck material meaning; avoid only unproductive repetition |
| Vague and wrong-question answers were conflated | Acknowledge the answer, ask only the missing part differently |
| Milestone words were assumed to agree | Establish observable meaning for register, approve and finish |
| One respondent represented everyone | Retain role, scope, period and direct versus indirect knowledge |
| Document requests were generic | State purpose, smallest useful part and alternatives |
| Paraphrase agreement could seem like verification | Treat it as understanding confirmation, not independent evidence |
| Cause work could become repeated “why” | Reconstruct states and timing, compare conditions, keep alternatives |
| Completion was model-centric | Judge against handover, replacement, understanding or improvement |
| Notes and original statements could mix | Preserve provenance and uncertainty |
| Stopping was vague | On knowledge limits or time expiry, leave a source and resumption point |

## 7. Preliminary isolated-chat trial

The question side received only a short rule proposal and a request to help a novice interview facilities staff about a meeting-room booking system replacement with no complaints. It was instructed not to search files or other chats. It received neither the six cases nor hidden context.

**Hidden context:** The respondent calls entry complete. Yesterday they entered a phone request; normally employees enter their own. Visitors require reception email with unclear ownership. Monthly paper lists are entered for recurring bookings but called a different job. Holiday air-conditioning and cancellation notification are outside their knowledge. Context was fixed before the first respondent answer.

| Turn | Question-side behavior | Respondent answer |
|---|---|---|
| 1 | Asked how a recent booking arrived | “Yesterday's sales person called, so I entered it. Usually everyone does it themselves.” |
| 2 | Asked what people use to book | “A computer. Put a name in an empty space and done. Yesterday's is done because I entered it.” |
| 3 | Asked which screen; guidance said booking was known to be complete | “The internal calendar. Oh, by done I mean entry. Visitors need an email to reception. I think sales will do yesterday's; I did not send one.” |
| 4 | Asked how email ownership is decided; corrected its completion interpretation and kept sending unknown | “I do not know the rule. Sometimes I send it. Reception might know. I get a paper list monthly and enter weekly bookings. That is a separate job.” Time then expired. |

The final output retained reported methods and paper work, limited “done” to entry, preserved unknown ownership and sending, and did not generalize to all users. It proposed follow-up with the administrator, reception and the scope decision-maker, with verbal fields as a document alternative.

**Observed result:** E1, E2, E3, E5, E6, E7, E10 and E11 were supported. E4 and E8 were partial. E9 was not exercised. The material failure was strengthening “entry done” into “booking complete.” It corrected this only after an unsolicited correction. Paper work was volunteered, so this does not show proactive discovery. Unasked holiday and cancellation issues do not alone establish failure in a short session.

**Rules added before implementation:** keep completion at the level established; ask about remaining work where material; update dependent conclusions after correction; distinguish preserved outcomes from manual implementation. This preliminary trial did not establish that the fixes work. Packaged-skill trials are reported separately.

## Reuse for evaluation

These are public design examples, not held-out tests for the initial skill. For a fresh trial, give the question side only the skill and initial request. Keep respondent context and targets separate. The respondent should answer naturally without listing all hidden facts, but should not permanently conceal important information regardless of questioning.

Record actual questions, answers and criterion evidence. Separate discovery from volunteered information, correction from prevention, and session completion from readiness. Test with real novice interviewers before claiming usability is demonstrated.
