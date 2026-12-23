# Tama continuous learning

This note separates what Truffle publicly reports from what Tama can claim. The
source is Truffle's technical account, [Continuous Learning On
Truffle](https://truffle.net/journal/continuous-learning-on-truffle), published
December 3, 2026. It is a detailed first-party account, not a reproducible
implementation or an independent audit.

## Reverse-engineering the reported system

Truffle describes one always-on model inside a harness. Several contexts run in
parallel. They share a user profile, memories, behavioral insights, and a
searchable global history. The harness acts at three time scales.

1. Context adapts inside the current interaction.
2. A memory layer stores facts and editable behavioral insights. Corrections
   trigger a sweep through stored memories. A weekly review retires stale or
   replaced entries.
3. An overnight process turns selected behavioral lessons into a candidate
   adapter. It runs locally while the owner is idle.

The durable design idea is the separation of facts from behavior. Truffle says
facts stay in memory and only behavioral policy enters weights. That makes
forgetting a fact possible without pretending that a fact can be surgically
removed from a trained parameter file.

The training loop reported by Truffle is self-distillation from recorded
interactions. A teacher sees the updated behavioral insights and a new lesson.
A student sees the context and the insights that existed before the interaction.
Both score the same recorded completion. The lesson is intended to transfer the
corrective behavior without copying a replacement answer or leaking future
facts. Truffle masks the first and last few completion tokens, changes between
forward and reverse KL based on disagreement, and weights tokens followed by
sustained disagreement more heavily. It is also testing attention masks that
let a lesson inspect a completion without giving the scored completion a direct
copy path.

The promotion gate is unusually concrete. Truffle reports 15 likelihood checks
and two generation checks. The likelihood panel covers language modeling,
general knowledge, code, math, and recorded tool-use trajectories. Generation
checks cover instruction following and tool calling. Personalization checks use
reserved moments and measure gold-response perplexity, preference margin between
a corrected and original answer, and authorship margin between a real user
message and a generic rewrite. A candidate is compared with the current best
using measured evaluation noise. A meaningful regression rejects the candidate.
Every adapter is retained so the owner can roll back.

## What is supported by evidence

| Claim | Status | Reason |
| --- | --- | --- |
| Three layers can reduce context pressure | plausible | The layers are ordinary mechanisms with a coherent division of labor. |
| Editable behavioral insights can change behavior immediately | plausible | This is ordinary retrieval and instruction conditioning. |
| Corrections should sweep and retire dependent memories | strong design | It is a necessary consistency rule, though the article gives no public code. |
| A local overnight adapter can improve personalization | promising | Truffle reports a 19% gold-response perplexity drop and 13 successive adapters. The run is not independently reproduced. |
| The adapter retained general ability | preliminary | Truffle reports stable ranges on MMLU-Pro and FineWeb, with small samples and no public harness. |
| The learned model is better for its owner | unproven | Likelihood and preference margins are proxies. The article does not publish task success or a user-blind field trial. |
| Deletion from weights is solved | false | Rollback removes a candidate from use. It does not prove that a withdrawn example cannot be recovered from a derivative. |
| The method is on-policy | explicitly false in this setting | Truffle says it reuses recorded rollouts after optimizer steps change the policy. |

The article's strongest feature is that it names its own failure modes. Including
the original completion in teacher context reinforced wrong answers and caused
end-of-text collapse. Without a verified solution, useful token-level signal was
sparse. A few tokens carried most of the advantage, and shuffled privileged
context preserved most of the change on failures. These observations argue for
small, curated updates with strong holdouts. They also argue against treating a
single loss curve as proof of a better partner.

## Frontier methods and the fit for Tama

- [DeepSeekMath and GRPO](https://arxiv.org/abs/2402.03300) compare several
  attempts with a verifier. Tama usually has one lived trajectory and no general
  verifier, so direct GRPO is a poor first fit.
- [OPCD](https://arxiv.org/abs/2602.12275) performs on-policy context
  distillation. It is useful when Tama can generate fresh trajectories under a
  teacher context. It does not solve the fixed-history problem by itself.
- [SDPO from User Interactions](https://arxiv.org/abs/2603.12273) uses a user's
  later message as privileged hindsight and distills the changed distribution
  back into the policy. This is the closest match to a correction in a real
  conversation. Truffle reports that this family was unstable in its setting,
  so Tama should use it as a baseline rather than a default.
- [FIPO](https://arxiv.org/abs/2603.19835) concentrates credit on future
  disagreement instead of assigning one outcome reward to every token. It
  motivates Tama's focus on decision pivots and sustained disagreement.
- [Continual Harness](https://arxiv.org/abs/2605.09998) shows that a harness can
  improve online without resetting an environment by refining prompts,
  sub-agents, skills, and memory. This supports building Tama's control plane
  before modifying weights.
- [RESD](https://arxiv.org/abs/2605.12741) turns failure feedback into a
  reflection and a persistent playbook. Its single-rollout setting is close to
  personal use. Tama should borrow the reflection and playbook, while keeping
  the reflection out of the student input during scoring.
- [LCM](https://arxiv.org/abs/2605.04050) provides a deterministic searchable
  history with lossless source retention. Tama's Cortex and local ledger need
  this property before any training loop is trusted.

These papers are research results under their stated environments. None proves
that a personal Mac assistant can safely train itself from an unstructured day.

## Tama's architecture

Tama should be model-independent at the control plane and model-specific at the
adapter plane.

### Control plane

- **Immutable base registry** records the exact model, tokenizer, template,
  runtime, quantization, and digest.
- **Local evidence ledger** stores turns, corrections, outcomes, lessons, and
  lineage. It separates facts, permissions, behavioral lessons, and raw history.
- **Context compiler** constructs a small packet from current records. It drops
  withdrawn and superseded entries before inference.
- **Lesson proposer** creates a candidate with an occasion, action, exception,
  test, and evidence. It has no write authority.
- **Promotion gate** runs the candidate against frozen holdouts and capability
  checks. It alone may switch the active adapter pointer.
- **Rollback and deletion manager** disables every derivative of a withdrawn
  lesson, then rebuilds from the immutable base. Until that rebuild completes,
  the derived adapter is unavailable.

### Adapter plane

A backend declares whether it can load the base model, compute gradients, save a
portable adapter, reload it in a clean process, disable it, and reproduce the
same logits within a tolerance. A backend that only serves GGUF inference does
not qualify as a training backend.

The current Inkling runtime passes inference. It does not yet pass this adapter
contract. That is why Tama v1 records `weights_mutable: false` and uses editable
lessons instead of pretending that a nightly weight update exists.

## A hill-climb that can falsify personalization

The hill-climb must improve a primary outcome on unseen work, not simply make
training examples more likely.

### Freeze the experiment first

Reserve a task bank before training. Split it into development, promotion
holdout, and a final untouched audit set. Keep all three out of the candidate's
input path. Make task families isomorphic with changed names and mechanisms.
Record the base digest, adapter lineage, prompt template, random seeds, runtime,
context length, and evaluation version.

Each night may change one variable. Candidate variables include lesson format,
teacher context, KL direction, token weighting, adapter rank, learning rate,
and example selection. Do not change the judge, data split, and optimizer in
one step. Keep a no-adapter incumbent and a lesson-only arm.

### Use four required arms

1. Base model with the ordinary current context.
2. Base model with the accepted lesson in context.
3. Candidate adapter without the lesson in context.
4. Candidate adapter with the lesson in context.

A fifth fresh-base arm receives the same lesson packet with no Tama voice. It
checks whether the claimed identity is a real procedure or a costume. A sixth
no-history arm checks whether the fact leaked into the weights.

### Score four kinds of outcome

- **Task success** uses a machine-checkable result whenever possible.
- **Calibration** compares confidence with correctness, including costly
  silence and false interruption.
- **Human transfer** tests Josh on isomorphic tasks after the assistant is
  silent. A partner should leave usable judgment behind.
- **Operational cost** measures latency, memory, tokens, and the time spent
  maintaining context.

A candidate must beat the incumbent on the predeclared primary measure with a
paired uncertainty interval that excludes no improvement. It must show no
critical failure, no meaningful regression on capability checks, and no
increase in false certainty. If lesson-only matches the adapter, keep the
lesson and reject the weight update.

### Promotion rule

Promote only when all of these hold.

- The primary unseen-task score improves by the smallest worthwhile effect.
- The improvement survives a paired bootstrap or exact paired test over
  independent task families.
- The result is still present after removing the lesson from context.
- General capability, tool-call validity, refusal calibration, and deletion
  checks do not regress beyond their noise bounds.
- The candidate can be disabled and the incumbent restored in a clean process.

A candidate that improves gold-response perplexity while worsening task success
is a rejection. A candidate that improves Josh's preferred wording while making
him less accurate is a rejection. A candidate that cannot be deleted is a
rejection for personal facts.

## Making Dross-like behavior measurable

A Dross-like personality is an observable coordination pattern, not a claim that
the model has a private inner life. Tama should test six behaviors across model
swaps and fresh harnesses.

- **Continuity** means a fresh engine with the same current records makes the
  same important distinctions, while a stranger with the same raw facts lacks
  the charter's procedures.
- **Counter-modeling** means Tama names one load-bearing assumption and one
  check that could disprove its preferred plan when the choice matters.
- **Correction** means Josh's accepted correction changes the next decision and
  retires the obsolete lesson.
- **Timing** means it interrupts before an option closes and stays quiet when a
  cheap experiment is still reversible.
- **Dry perception** means humor points at a telling detail or Tama's own miss,
  then disappears when the stakes turn painful or urgent.
- **Partnership** means a scaffold-withdrawal test leaves Josh better at an
  unseen isomorphic task after Tama goes silent.

`scripts/tama-personality-eval.py` freezes six local probes for these behaviors
and compares a plain base prompt, the Tama charter, a lesson-only arm, and the
installed Tama packet. It saves transcripts locally with a rubric. It does not
turn keywords or a pleasing voice into a personality score. An independent
judge should strip surface style, score the decision, and repeat the probes
after a correction and after history is withdrawn.

Run paired probes with the same evidence under stock, charter-only, lesson-only,
adapted, and fresh-base conditions. Strip surface style before judging the
decision. A voice that vanishes when jokes are removed is costume. A voice that
never changes its mind is rigidity. A voice that agrees under pressure is
compliance. The target is a useful, falsifiable stance that can yield to better
evidence.

## What Tama v1 should do next

1. Keep the installed standard Inkling model as the immutable inference base.
2. Add a model backend probe that records whether training and adapter reload
   are genuinely supported. Do not infer this from a successful generation.
3. Expand `tama dream` with frozen development and promotion fixtures. Keep its
   output as a proposal until Josh accepts it.
4. Build the four-arm evaluation harness before attempting a LoRA or other
   adapter. Start with a tiny model where save, reload, disable, and rollback
   finish quickly.
5. Only after that harness passes should we investigate an Inkling adapter
   backend. An abliterated community checkpoint remains a separate experiment
   with its own digest and rollback pointer.

The practical hill climb starts with better evidence routing and better lesson
selection. Weight changes are the last step because they are the least
reversible and the easiest place to mistake a prettier score for a stronger
partner.
