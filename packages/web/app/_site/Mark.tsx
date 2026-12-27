/** One drawing for the logo and the small icon in the label, so the two never drift apart. */
export function CoinGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="18" cy="20" r="9" stroke="currentColor" strokeWidth="2" />
      <circle cx="18" cy="8.6" r="2.4" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="18" cy="20" r="1.8" fill="currentColor" />
    </svg>
  );
}

export function Mark() {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-flex",
        width: 36,
        height: 36,
        borderRadius: 8,
        background: "var(--ink)",
        color: "var(--gold)",
      }}
    >
      <CoinGlyph size={36} />
    </span>
  );
}
