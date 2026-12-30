// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A masjid detail that OpenMasjidOS may already know. While our own box is blank its value is used and
 * shown as OpenMasjidOS's; the box stays blank, so saving the form around it never makes it ours.
 */
export function InheritedField({ id, label, value, inherited = '', onChange, children, ...rest }: {
  /** The id of the box in `children`. */
  id: string;
  label: ReactNode;
  value: string;
  inherited?: string;
  onChange: (v: string) => void;
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [changing, setChanging] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  // Both buttons replace themselves, so focus is moved to what took their place.
  const moved = useRef(false);
  const showing = !!inherited && !value && !changing;
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (showing ? changeRef.current : document.getElementById(id))?.focus();
  }, [showing, id]);

  if (showing) {
    return (
      <div className="field" {...rest}>
        <span className="label">{label}</span>
        <div className="inherited">
          <bdi className="inherited__value" id={`${id}-from`}>{inherited}</bdi>
          <span className="hint">From OpenMasjidOS</span>
          <button ref={changeRef} type="button" className="c-btn c-btn--quiet c-btn--sm" aria-describedby={`${id}-from`} onClick={() => { moved.current = true; setChanging(true); }}>
            Change
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="field" {...rest}>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {inherited && value.trim() !== inherited && (
        <button
          type="button"
          className="c-btn c-btn--quiet c-btn--sm"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => { moved.current = true; setChanging(false); onChange(''); }}
        >
          <span>Use OpenMasjidOS’s: <bdi>{inherited}</bdi></span>
        </button>
      )}
    </div>
  );
}
