# Project LORE — Agent Brain v2

This folder contains a clean, reproducible fine-tuning curriculum for
`meta-llama/Llama-3.2-3B-Instruct`. It replaces the original 50-example
`<thought> / [JOURNAL] / [ACTION]` dataset with examples that match LORE's
current runtime interfaces.

The dataset trains decision policy, grounding, concise public monologue,
human interaction, survival journaling, and evidence-based tactic evaluation.
It does **not** attempt to memorize every Minecraft fact or encode “free will.”
Recipes, block properties, and version-sensitive facts should continue to come
from LORE's runtime game catalog. Goals, memory, consequences, self-chosen
projects, and action selection are what create meaningful autonomy in the full
system.

## Dataset inventory

| File | Rows | Purpose |
|---|---:|---|
| `data/lore_sft_train.jsonl` | 4,240 | Main supervised fine-tuning set |
| `data/lore_sft_validation.jsonl` | 530 | Loss monitoring and checkpoint selection |
| `data/lore_sft_eval.jsonl` | 530 | Held-out final evaluation; do not train on it |
| `data/lore_dpo_train.jsonl` | 1,600 | Optional preference stage after SFT proves stable |
| `data/lore_dpo_validation.jsonl` | 200 | Optional preference validation |

The 5,300 SFT examples contain:

- 4,000 planning decisions using every production action;
- 500 grounded player-chat responses;
- 400 first-person dawn journal entries; and
- 400 measured tactic verdicts.

Planning examples deliberately give additional weight to early survival,
material batching, tool progression, retreat, and safe building. Those are the
failure modes observed in the first live tests. The preference set contrasts a
grounded chosen action with a well-formed but contextually wrong alternative.

All files use TRL's conversational prompt/completion JSONL format:

```json
{
  "prompt": [
    {"role": "system", "content": "..."},
    {"role": "user", "content": "..."}
  ],
  "completion": [
    {"role": "assistant", "content": "..."}
  ]
}
```

`id`, `task`, and `meta` are audit fields. The training script removes them
before passing examples to TRL.

## Recommended first training run on a Colab T4

Start from the clean instruct checkpoint, not the adapter trained on the old 50
examples. The included script performs 4-bit NF4 QLoRA, trains only on assistant
completions, uses FP16 for T4 compatibility, and saves a LoRA adapter rather
than trying to merge a full model in limited VRAM.

1. Upload the entire `Agent-Brain` folder to the root of Google Drive.
2. In Colab, choose **Runtime → Change runtime type → T4 GPU**.
3. Accept access to the gated Meta model on Hugging Face, then create a read
   token for that account.
4. Run these Colab cells:

```python
from google.colab import drive
drive.mount("/content/drive")
```

```python
!pip install -q -r "/content/drive/MyDrive/Agent-Brain/requirements-colab.txt"
```

Restart the Colab runtime after installation if Colab asks you to, then:

```python
from huggingface_hub import login
login()  # paste the Hugging Face read token; do not put it in the notebook
```

```python
!python "/content/drive/MyDrive/Agent-Brain/train_colab_qlora.py" \
  --data-dir "/content/drive/MyDrive/Agent-Brain/data" \
  --output-dir "/content/drive/MyDrive/Agent-Brain/runs/lore-v2-sft"
```

The final adapter will be written to:

`Agent-Brain/runs/lore-v2-sft/final_adapter`

The defaults are intentionally conservative for a 16 GB T4: batch size 1,
gradient accumulation 16, 1,536-token maximum length, rank-16 LoRA, and two
epochs. If CUDA runs out of memory, retry with `--max-length 1024`. Do not raise
the epoch count until held-out and live behavior show underfitting; more passes
can make a 3B model imitate templates instead of generalizing.

## Training order

1. Train the SFT adapter.
2. Measure strict JSON validity, correct action choice, unsupported claims, chat
   length, and journal grounding on `lore_sft_eval.jsonl`.
3. Run controlled Minecraft trials with fixed seeds and compare survival time,
   item recovery, build completion, damage, and repeated-loop rate against the
   current model.
4. Export successful and failed real decisions from LORE's flight recorder.
5. Only then consider DPO. Replace or augment the synthetic preference pairs
   with real chosen/rejected outcomes before treating that stage as production.

The DPO files are included as a reviewed starting curriculum, but the first
adapter should be SFT-only. This makes it possible to identify whether a failure
came from supervised behavior, preference optimization, or the runtime action
system.

For the automated portion of step 2, run this in Colab after training:

```python
!python "/content/drive/MyDrive/Agent-Brain/evaluate_adapter.py" \
  --adapter-dir "/content/drive/MyDrive/Agent-Brain/runs/lore-v2-sft/final_adapter" \
  --data-file "/content/drive/MyDrive/Agent-Brain/data/lore_sft_eval.jsonl" \
  --output-file "/content/drive/MyDrive/Agent-Brain/runs/lore-v2-sft/eval_predictions.jsonl"
```

This scores format and expected decisions and saves every prediction for manual
grounding review. It cannot determine whether prose invented a subtle fact, so
human review and the controlled live trials remain required.

## Rebuild and validate locally

The JSONL files are generated deterministically. From the project root:

```powershell
node .\Agent-Brain\scripts\generate_dataset.mjs
node .\Agent-Brain\scripts\validate_dataset.mjs
```

Validation checks strict schemas, every action, row counts, file hashes, chat
and journal constraints, chosen/rejected differences, unique IDs, and exact
prompt leakage across train, validation, and evaluation splits.

## Important boundary

Fine-tuning improves LORE's prior for making and expressing decisions. It does
not make a 3B model reliably simulate the Minecraft world, execute precise
movement, remember indefinitely, or become AGI. Those capabilities still depend
on verified telemetry, deterministic skills, spatial checks, episodic and
semantic memory, outcome scoring, and a runtime that can reject unsafe or
impossible actions. The model should choose among real affordances; it should
not be asked to hallucinate the affordances themselves.
