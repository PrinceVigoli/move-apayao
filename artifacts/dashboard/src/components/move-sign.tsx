/**
 * The sign of MOVE Apayao: a road in the shape of an M, from the pin to
 * the stop, as on the icons of the apps. It brings its own ground, so it can
 * stand on the dark menu and on white. public/favicon.svg shows the same sign
 * in a simpler form for the browser tab.
 */
export function MoveSign({ className }: { className?: string }) {
  return (
    <svg viewBox="70 92 880 880" aria-hidden="true" className={className}>
      <rect x="70" y="92" width="880" height="880" rx="193.6" fill="#F9F5F0"/>
      <path d="M236 700L290.85 336.28A48 48 0 0 1 380.37 320.31L510 556L639.52 320.5A48 48 0 0 1 729.05 336.52L788 730" fill="none" stroke="#075F36" strokeWidth="150" strokeLinejoin="round"/>
      <circle cx="230" cy="712" r="134" fill="#F9F5F0"/>
      <circle cx="794" cy="742" r="134" fill="#F9F5F0"/>
      <path d="M132 706a98 98 0 0 1 196 0c0 35-14 57-28 75l-52 64a23 23 0 0 1-36 0l-52-64c-14-18-28-40-28-75Z" fill="#075F36"/>
      <circle cx="230" cy="706" r="41" fill="#F9F5F0"/>
      <circle cx="794" cy="744" r="99" fill="#FF5331"/>
    </svg>
  )
}
