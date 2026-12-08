import { useState } from 'react';
import type { Test } from './data';

/** "About" beside a test name: closed until opened, then a short description and a link to ptex.au. */
export function About({ t }: { t: Test }) {
  const [open, setOpen] = useState(false);
  if (!t.about) return null;
  return (
    <>
      <button type="button" className="about-btn" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>
        {open ? 'Hide' : 'About'}
      </button>
      {open && (
        <span className="about-text">
          {t.about}
          {t.ptex && <> <a href={`https://ptex.au/ptests.php?q=${encodeURIComponent(t.ptex)}`} target="_blank" rel="noreferrer">More on ptex.au</a></>}
        </span>
      )}
    </>
  );
}
