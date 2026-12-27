import type { CSSProperties } from "react";
import type { Story } from "./Story";

type Props = {
  button: Story["button"];
  onPress: () => void;
  onInterest: () => void;
};

export function Actions({ button, onPress, onInterest }: Props) {
  const { label, spinner, disabled } = button;
  return (
    <div className="actions rise" style={{ "--i": 3 } as CSSProperties}>
      {/* aria-disabled and not disabled, so keyboard focus stays on the button while it works. */}
      <button
        type="button"
        className="btn btn-main"
        aria-disabled={disabled}
        data-idle-wait={disabled && !spinner}
        onClick={disabled ? undefined : onPress}
        onPointerEnter={onInterest}
        onFocus={onInterest}
      >
        <span>{label}</span>
        {spinner ? (
          <span className="spinner" aria-hidden="true" />
        ) : (
          <svg className="arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M4 10h11M11 5l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      <a href="#next" className="btn btn-quiet">
        How it works
      </a>
    </div>
  );
}
