// One line icon for warnings: 16px, 1.5 stroke, inherits the text colour of its parent.
// Replaces the warning-sign glyph, whose size and colour change from OS to OS.
export function WarnIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`mr-1 inline-block shrink-0 align-text-bottom ${className}`}
    >
      <path d="M8 2.5 14 13H2L8 2.5Z" />
      <path d="M8 6.75v2.75" />
      <path d="M8 11.5h.01" />
    </svg>
  );
}
