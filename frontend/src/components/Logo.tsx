/** QRoute mark: a "Q" whose tail is a route, ending at a destination pin. */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className="logo-mark">
      <rect width="40" height="40" rx="11" fill="#0b3d4c" />
      <circle cx="18.5" cy="18" r="9" fill="none" stroke="#fff" strokeWidth="3.4" />
      <path d="M22.5 22.5 C 26 25, 25 29, 30 30.5" fill="none" stroke="#5eead4" strokeWidth="3.4" strokeLinecap="round" strokeDasharray="0.1 0" />
      <circle cx="31" cy="30.8" r="2.6" fill="#f59e0b" stroke="#0b3d4c" strokeWidth="1.2" />
      <circle cx="18.5" cy="9" r="2.2" fill="#22a06b" stroke="#0b3d4c" strokeWidth="1" />
    </svg>
  );
}
