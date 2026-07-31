#!/usr/bin/env python3
"""T4-friendly QLoRA SFT for Project LORE's Llama 3.2 3B adapter.

Run this inside Google Colab after mounting Drive and installing the pinned
requirements. The script intentionally saves an adapter rather than merging a
full model, which keeps VRAM and storage use modest.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from datasets import load_dataset
from peft import LoraConfig, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, set_seed
from trl import SFTConfig, SFTTrainer


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--model-id", default="meta-llama/Llama-3.2-3B-Instruct")
    parser.add_argument("--epochs", type=float, default=2.0)
    parser.add_argument("--learning-rate", type=float, default=1.0e-4)
    parser.add_argument("--max-length", type=int, default=1536)
    parser.add_argument("--seed", type=int, default=3407)
    parser.add_argument("--resume-from-checkpoint", default=None)
    return parser.parse_args()


def keep_training_columns(dataset):
    removable = [name for name in dataset.column_names if name not in {"prompt", "completion"}]
    return dataset.remove_columns(removable)


def main() -> None:
    args = parse_args()
    set_seed(args.seed)

    train_file = args.data_dir / "lore_sft_train.jsonl"
    validation_file = args.data_dir / "lore_sft_validation.jsonl"
    if not train_file.is_file() or not validation_file.is_file():
        raise FileNotFoundError(
            f"Expected lore_sft_train.jsonl and lore_sft_validation.jsonl in {args.data_dir}"
        )

    raw = load_dataset(
        "json",
        data_files={"train": str(train_file), "validation": str(validation_file)},
    )
    train_dataset = keep_training_columns(raw["train"])
    validation_dataset = keep_training_columns(raw["validation"])

    tokenizer = AutoTokenizer.from_pretrained(args.model_id, use_fast=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"

    quantization_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )
    model = AutoModelForCausalLM.from_pretrained(
        args.model_id,
        quantization_config=quantization_config,
        device_map="auto",
        torch_dtype=torch.float16,
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)

    peft_config = LoraConfig(
        task_type="CAUSAL_LM",
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        bias="none",
        target_modules="all-linear",
    )

    training_args = SFTConfig(
        output_dir=str(args.output_dir),
        num_train_epochs=args.epochs,
        learning_rate=args.learning_rate,
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        per_device_train_batch_size=1,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=16,
        gradient_checkpointing=True,
        gradient_checkpointing_kwargs={"use_reentrant": False},
        optim="paged_adamw_8bit",
        fp16=True,
        bf16=False,
        max_length=args.max_length,
        completion_only_loss=True,
        packing=False,
        eval_strategy="steps",
        eval_steps=100,
        save_strategy="steps",
        save_steps=100,
        save_total_limit=2,
        logging_steps=10,
        report_to="none",
        dataset_num_proc=2,
        seed=args.seed,
    )

    trainer = SFTTrainer(
        model=model,
        args=training_args,
        train_dataset=train_dataset,
        eval_dataset=validation_dataset,
        processing_class=tokenizer,
        peft_config=peft_config,
    )
    result = trainer.train(resume_from_checkpoint=args.resume_from_checkpoint)
    metrics = dict(result.metrics)
    metrics.update(trainer.evaluate())

    args.output_dir.mkdir(parents=True, exist_ok=True)
    trainer.save_model(str(args.output_dir / "final_adapter"))
    tokenizer.save_pretrained(str(args.output_dir / "final_adapter"))
    (args.output_dir / "training_metrics.json").write_text(
        json.dumps(metrics, indent=2, sort_keys=True), encoding="utf-8"
    )
    print(f"Saved adapter and tokenizer to {args.output_dir / 'final_adapter'}")


if __name__ == "__main__":
    main()
