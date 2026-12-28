"use client";

import { useId, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { StartStep } from "../_chain/practice.ts";
import { AMOUNTS, LENGTHS } from "../_chain/stage.ts";
import { ControlButton } from "./Controls";
import type { Choice, Control } from "./scene";

const STEPS: { step: StartStep; line: string }[] = [
  { step: "accounts", line: "Making two accounts" },
  { step: "dollars", line: "Getting test dollars" },
  { step: "pool", line: "The shop fills its bonus pool" },
  { step: "plan", line: "You and the shop both sign" },
];

type FormProps = {
  choice: Choice;
  onChoose: (next: Choice) => void;
  main: Control;
  onStart: () => void;
};

/** The two questions and the button that opens a practice necklace. */
export function StartForm({ choice, onChoose, main, onStart }: FormProps) {
  return (
    <div className="pr-form">
      <Choices
        label="A month"
        options={AMOUNTS.map((amount) => ({ value: amount, text: `$${amount}` }))}
        value={choice.amount}
        onPick={(amount) => onChoose({ ...choice, amount })}
      />
      <Choices
        label="How long"
        options={LENGTHS.map((months) => ({ value: months, text: `${months} months` }))}
        value={choice.months}
        onPick={(months) => onChoose({ ...choice, months })}
      />
      <p className="pr-form-note">A month lasts 30 seconds here. Pay every month on time and the shop adds one month of gold.</p>
      <div className="pr-actions">
        <ControlButton control={main} look="main" working={null} locked={false} onPress={onStart} />
      </div>
    </div>
  );
}

type ChoicesProps<T extends number> = {
  label: string;
  options: { value: T; text: string }[];
  value: T;
  onPick: (value: T) => void;
};

/** One question as a row of choices. Arrow keys move the choice, and the group is one stop for the Tab key. */
function Choices<T extends number>({ label, options, value, onPick }: ChoicesProps<T>) {
  const labelId = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (event: KeyboardEvent, index: number) => {
    const last = options.length - 1;
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (index + 1) % options.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (index + last) % options.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (target === null) return;
    event.preventDefault();
    const next = options[target];
    if (next === undefined) return;
    onPick(next.value);
    buttons.current[target]?.focus();
  };

  return (
    <div className="pr-choices">
      <p className="pr-choices-label" id={labelId}>
        {label}
      </p>
      <div className="pr-choices-row" role="radiogroup" aria-labelledby={labelId}>
        {options.map((option, index) => {
          const checked = option.value === value;
          return (
            <button
              key={option.value}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className="pr-choice"
              onClick={() => onPick(option.value)}
              onKeyDown={(event) => move(event, index)}
            >
              {option.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The form turned into four lines that tick off as the practice moves from step to step. */
export function StartSteps({ step }: { step: StartStep | undefined }) {
  const at = step === undefined ? 0 : STEPS.findIndex((entry) => entry.step === step);
  return (
    <div className="pr-steps">
      <ol className="pr-steps-list">
        {STEPS.map((entry, index) => {
          const state = index < at ? "done" : index === at ? "now" : "next";
          return (
            <li key={entry.step} className="pr-step" data-state={state} aria-current={state === "now" ? "step" : undefined}>
              <span className="pr-step-mark" aria-hidden="true">
                {state === "done" && (
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                    <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
                {state === "now" && <span className="pr-step-spinner" />}
              </span>
              <span>{entry.line}</span>
            </li>
          );
        })}
      </ol>
      <p className="pr-form-note">About 40 seconds.</p>
    </div>
  );
}

/** The words of the step the practice is on, which a screen reader hears as the steps move. */
export function stepWords(step: StartStep | undefined): string {
  return STEPS[step === undefined ? 0 : Math.max(STEPS.findIndex((entry) => entry.step === step), 0)]?.line ?? "";
}
