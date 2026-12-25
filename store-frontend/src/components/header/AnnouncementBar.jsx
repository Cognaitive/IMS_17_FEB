export default function AnnouncementBar() {
  return (
    <div
      className="w-full bg-neutral-950 border-b border-white/5"
      role="region"
      aria-label="Christmas offer"
    >
      <p className="mx-auto max-w-7xl px-4 py-2 text-center text-[11px] font-medium tracking-wide text-white/90 sm:text-xs">
        Christmas offer: use{' '}
        <span className="font-semibold tracking-[0.12em] text-gold">CHRISTMAS10</span>
        {' '}for 10% off, up to ₹2,000.
      </p>
    </div>
  )
}
