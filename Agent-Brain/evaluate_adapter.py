#!/usr/bin/env python3
"""Deterministic held-out checks for a Project LORE LoRA adapter."""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig


PLAN_KEYS = {
    "state_assessment", "lesson_applied", "tactic", "narration",
    "goal", "action", "args",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--adapter-dir", type=Path, required=True)
    parser.add_argument("--data-file", type=Path, required=True)
    parser.add_argument("--output-file", type=Path, required=True)
    parser.add_argument("--model-id", default="meta-llama/Llama-3.2-3B-Instruct")
    parser.add_argument("--max-examples", type=int, default=0, help="0 evaluates the full file")
    parser.add_argument("--max-new-tokens", type=int, default=384)
    return parser.parse_args()


def read_rows(path: Path, limit: int) -> list[dict]:
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return rows[:limit] if limit > 0 else rows


def strict_json(text: str):
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def count_sentences(text: str) -> int:
    return len(re.findall(r"[.!?](?=\s|$)", text))


def score(row: dict, output: str) -> dict[str, bool]:
    task = row["task"]
    checks: dict[str, bool] = {"nonempty": bool(output.strip())}
    if task == "plan":
        parsed = strict_json(output)
        checks["strict_json"] = isinstance(parsed, dict)
        checks["exact_schema"] = isinstance(parsed, dict) and set(parsed) == PLAN_KEYS
        checks["correct_action"] = isinstance(parsed, dict) and parsed.get("action") == row["meta"]["expected_action"]
        narration = parsed.get("narration", "") if isinstance(parsed, dict) else ""
        checks["narration_length"] = 2 <= count_sentences(narration) <= 3
    elif task == "verdict":
        parsed = strict_json(output)
        checks["strict_json"] = isinstance(parsed, dict)
        checks["exact_schema"] = isinstance(parsed, dict) and set(parsed) == {"verdict", "reason"}
        checks["correct_verdict"] = isinstance(parsed, dict) and parsed.get("verdict") == row["meta"]["expected_verdict"]
    elif task == "chat":
        checks["under_200_chars"] = len(output) <= 200
        checks["one_plain_line"] = "\n" not in output and "```" not in output
    elif task == "journal":
        checks["four_to_seven_sentences"] = 4 <= count_sentences(output) <= 7
        checks["plain_prose"] = "```" not in output and not output.lstrip().startswith(("{", "#"))
    return checks


def main() -> None:
    args = parse_args()
    rows = read_rows(args.data_file, args.max_examples)
    if not rows:
        raise ValueError("No evaluation rows found")

    tokenizer = AutoTokenizer.from_pretrained(args.model_id, use_fast=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    quantization_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )
    base = AutoModelForCausalLM.from_pretrained(
        args.model_id,
        quantization_config=quantization_config,
        device_map="auto",
        torch_dtype=torch.float16,
    )
    model = PeftModel.from_pretrained(base, str(args.adapter_dir))
    model.eval()

    results = []
    totals: Counter[str] = Counter()
    passes: Counter[str] = Counter()
    task_counts: Counter[str] = Counter()

    for index, row in enumerate(rows, start=1):
        prompt = tokenizer.apply_chat_template(
            row["prompt"], tokenize=False, add_generation_prompt=True
        )
        inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
        with torch.inference_mode():
            generated = model.generate(
                **inputs,
                max_new_tokens=args.max_new_tokens,
                do_sample=False,
                pad_token_id=tokenizer.eos_token_id,
            )
        new_tokens = generated[0, inputs["input_ids"].shape[1]:]
        output = tokenizer.decode(new_tokens, skip_special_tokens=True).strip()
        checks = score(row, output)
        task_counts[row["task"]] += 1
        for name, passed in checks.items():
            key = f"{row['task']}.{name}"
            totals[key] += 1
            passes[key] += int(passed)
        results.append({"id": row["id"], "task": row["task"], "output": output, "checks": checks})
        if index % 25 == 0:
            print(f"Evaluated {index}/{len(rows)}")

    args.output_file.parent.mkdir(parents=True, exist_ok=True)
    args.output_file.write_text(
        "".join(json.dumps(result, ensure_ascii=False) + "\n" for result in results),
        encoding="utf-8",
    )

    report = {
        "examples": len(rows),
        "tasks": dict(sorted(task_counts.items())),
        "checks": {
            key: {"passed": passes[key], "total": total, "rate": round(passes[key] / total, 4)}
            for key, total in sorted(totals.items())
        },
        "predictions": str(args.output_file),
    }
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
