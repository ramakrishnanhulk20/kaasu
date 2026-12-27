"use client";

export const TYPEFACES = [
  { id: "anek", name: "Anek" },
  { id: "tiro", name: "Tiro" },
  { id: "arima", name: "Arima" },
] as const;

export const STAGE_COLOURS = [
  { id: "green", name: "Green" },
  { id: "peacock", name: "Peacock" },
  { id: "ink", name: "Ink" },
] as const;

export type Typeface = (typeof TYPEFACES)[number]["id"];
export type StageColour = (typeof STAGE_COLOURS)[number]["id"];

/** Only a value that matches the list exactly counts. Anything else is the first one. */
export function readTypeface(value: string | undefined): Typeface {
  return TYPEFACES.find((item) => item.id === value)?.id ?? "anek";
}

export function readStageColour(value: string | undefined): StageColour {
  return STAGE_COLOURS.find((item) => item.id === value)?.id ?? "green";
}

type Props = {
  typeface: Typeface;
  stageColour: StageColour;
  onTypeface: (value: Typeface) => void;
  onStageColour: (value: StageColour) => void;
};

/** A bar for choosing the look while the lab page is being judged. It is not part of the product. */
export function LookSwitch({ typeface, stageColour, onTypeface, onStageColour }: Props) {
  return (
    <div className="look-switch" data-look-switch>
      <div className="look-group" role="group" aria-label="Typeface">
        <span className="look-name" aria-hidden="true">
          Typeface
        </span>
        {TYPEFACES.map((item) => (
          <button
            key={item.id}
            type="button"
            className="look-button"
            aria-pressed={typeface === item.id}
            onClick={() => onTypeface(item.id)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="look-group" role="group" aria-label="Stage">
        <span className="look-name" aria-hidden="true">
          Stage
        </span>
        {STAGE_COLOURS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="look-button"
            aria-pressed={stageColour === item.id}
            onClick={() => onStageColour(item.id)}
          >
            {item.name}
          </button>
        ))}
      </div>
    </div>
  );
}
