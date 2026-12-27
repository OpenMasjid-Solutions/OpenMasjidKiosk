// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// How tuition stands with OpenMasjid Students, wherever the panel says it: the appeal editor, the
// appeals list, the dashboard and Settings. One set of words, so they never disagree.
import { useEffect, useState } from 'react';
import { getTuitionLink, type TuitionLink } from './api';
import { appUrl, OsText, OutLink } from './osLink';
import { ResultLine } from './ui';

/** Asked when it is first needed, and again each time the admin comes back to this tab, which is when
 *  they have just changed something in the other one. `null` until known, and while it can't be read. */
export function useTuitionLink(on = true): TuitionLink | null {
  const [link, setLink] = useState<TuitionLink | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      getTuitionLink().then((l) => alive && setLink(l), () => alive && setLink(null));
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', ask);
    };
  }, [on]);
  return link;
}

/** "Ready — An-Noor (USD)", "Not installed", "Switched off in Students" or "Unreachable". */
export function tuitionStatus(l: TuitionLink): string {
  switch (l.state) {
    case 'ready':
      return `Ready${l.schoolName ? ` — ${l.schoolName}` : ''}${l.currency ? ` (${l.currency})` : ''}`;
    case 'off':
      return 'Switched off in Students';
    case 'not-installed':
      return 'Not installed';
    case 'standalone':
      return 'Not connected to OpenMasjidOS';
    default:
      return 'Unreachable';
  }
}

const studentsPayments = () => appUrl('students', '/?go=settings/payments');

const NEXT: Record<TuitionLink['state'], string> = {
  ready: '',
  off: 'Kiosks hide this appeal until tuition is switched on there.',
  'not-installed': 'Install OpenMasjid Students from OpenMasjidOS and let it work with Kiosk. Kiosks hide this appeal until then.',
  standalone: 'Tuition needs OpenMasjidOS and OpenMasjid Students.',
  unreachable: 'It didn’t answer just now, and kiosks take no tuition until it does. Check that OpenMasjid Students is running.',
};

/** The same, as a line of its own with what to do about it. */
export function TuitionStatusLine({ link }: { link: TuitionLink }) {
  const ok = link.state === 'ready';
  return (
    <ResultLine ok={ok} live={false}>
      OpenMasjid Students: {tuitionStatus(link)}
      {ok ? '' : `. ${NEXT[link.state]}`}
      {link.state === 'off' && <> <OutLink href={studentsPayments()}>Open its payment settings</OutLink></>}
    </ResultLine>
  );
}

/** What is wrong when the two apps are on different Stripe accounts, in full. */
export function MismatchText({ link }: { link: TuitionLink }) {
  const theirs = link.studentsAccountLabel ? <>“<bdi>{link.studentsAccountLabel}</bdi>”</> : null;
  return (
    <>
      <b>Tuition is paused on the kiosks.</b> The card reader takes payments with{' '}
      {link.accountLabel ? <>“<bdi>{link.accountLabel}</bdi>”</> : 'one Stripe account'}, but OpenMasjid Students chose{' '}
      {theirs ?? 'another one'} for tuition. Parents can’t pay at a kiosk, and nothing is charged. To fix it, move the card
      reader: in <a href="#settings/payments">Settings → Payments</a>, choose {theirs ?? 'the account Students uses'} and set the
      card reader’s location there. Appeals without an account of their own will use it too.{' '}
      {!theirs && <OsText text="If it isn’t in the list, let Kiosk use it in OpenMasjidOS → Settings → Payments. " />}
      Or choose the reader’s account in <OutLink href={studentsPayments()}>OpenMasjid Students</OutLink>.
    </>
  );
}
