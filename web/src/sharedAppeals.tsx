// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Showing the appeals kept in OpenMasjid Donations instead of Kiosk's own: switching to them and back,
 *  and what an admin has to know meanwhile. The rules are the server's (server/src/shared-appeals.ts). */
import { useState } from 'react';
import { HeartHandshake } from 'lucide-react';
import { errorText, previewAppeals, setAppealsSource, setMainCampaign, syncAppeals, type AppealsPreview, type Campaign, type CampaignsData } from './api';
import { formatDateTime } from './dates';
import { Modal } from './modal';
import { formatMoney } from './money';
import { appUrl, OutLink } from './osLink';
import { ResultLine, useClock, useReturnFocus } from './ui';

/** An appeal's own page in OpenMasjid Donations, or its page for a new one. */
export const donationsHref = (appealId?: string): string =>
  appUrl('donations', appealId ? `/admin?go=appeals&item=${encodeURIComponent(appealId)}` : '/admin?go=appeals&open=new');

/** The same warning before the switch and after it. Kiosk always uses its own Stripe keys. */
function TestModeText({ theirs, ours }: { theirs: boolean | null; ours: boolean | null }) {
  if (theirs === null || ours === null || theirs === ours) return null;
  return (
    <p className="note-danger shared-note">
      {theirs
        ? 'OpenMasjid Donations is in test mode, but your kiosks take real money.'
        : 'OpenMasjid Donations takes real money, but your kiosks are in test mode: a gift at a kiosk takes no real money.'}
    </p>
  );
}

/** Everything about the shared appeals that needs an admin. */
export function AppealsWarnings({ data, reload }: { data: CampaignsData; reload: () => Promise<unknown> }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const { sync, lostMain, testMode } = data.appeals;
  if (!sync) return null;
  const main = data.campaigns.find((c) => c.isMain);
  const keep = async () => {
    if (busy || !main) return;
    setBusy(true);
    setErr('');
    try {
      await setMainCampaign(main.id);
      await reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {lostMain && main && (
        <div className="note-danger shared-note">
          <p>
            Your main appeal, “<bdi>{lostMain}</bdi>”, can’t be shown any more, so the kiosks now start with “<bdi>{main.title}</bdi>”. Choose a new main appeal: press
            Make main on another one in <a href="#appeals">Appeals</a>, or keep this one.
          </p>
          <button type="button" className="btn btn--ghost btn--sm" aria-disabled={busy} onClick={() => void keep()}>
            {busy ? 'Saving…' : <span>Keep “<bdi>{main.title}</bdi>”</span>}
          </button>
          {err && <ResultLine ok={false}>{err}</ResultLine>}
        </div>
      )}
      {data.campaigns.map(
        (c) =>
          c.shared?.hold === 'account' && (
            <p className="note-danger shared-note" key={c.id}>
              “<bdi>{c.title}</bdi>” isn’t on your kiosks yet. In OpenMasjid Donations it is paid into a Stripe account that isn’t the one your card readers use, or that we
              can’t check. <a href={`#campaign/${c.id}`}>Choose its account here</a> to show it.
            </p>
          ),
      )}
      {sync.problem === 'currency' && (
        <p className="note-danger shared-note">
          OpenMasjid Donations now takes {sync.theirCurrency}, but Kiosk takes {data.currency}. Your kiosks keep the amounts they had, and nothing is converted. Choose the
          same currency in both apps.
        </p>
      )}
      <TestModeText theirs={sync.theirTestMode} ours={testMode ?? null} />
    </>
  );
}

const amounts = (c: Campaign, currency: string): string =>
  [...c.presetsMinor.map((n) => formatMoney(n, currency)), ...(c.allowCustom ? ['any amount'] : [])].join(' · ');

export function SharedAppealsCard({ data, reload }: { data: CampaignsData; reload: () => Promise<unknown> }) {
  const clock = useClock();
  const [preview, setPreview] = useState<AppealsPreview | null>(null);
  const [busy, setBusy] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [err, setErr] = useState('');
  const leaveRef = useReturnFocus(leaving);
  const { source, available, sync } = data.appeals;
  if (source === 'local' && !available) return null; // nothing to share with on its own

  const run = async (what: string, fn: () => Promise<unknown>) => {
    if (busy) return; // aria-disabled, so the pressed button keeps focus
    setBusy(what);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <section className="glass panel">
      <div className="card-head">
        <HeartHandshake size={18} className="panel-ico" aria-hidden="true" />
        <div className="card-head__main">
          <h2 className="section-title-inline">Appeals from OpenMasjid Donations</h2>
          {source === 'donations' && sync ? (
            <p className="muted">Using appeals from OpenMasjid Donations, updated {formatDateTime(sync.updatedAt, clock)}.</p>
          ) : (
            <p className="muted">
              Keep one list for your website and your kiosks. Your own appeals here stay as they are, and you can go back to them at any time.
            </p>
          )}
        </div>
      </div>

      {source === 'donations' && sync && (
        <>
          {sync.problem === 'silent' && (
            <p className="note">
              OpenMasjid Donations hasn’t answered since {formatDateTime(sync.answeredAt, clock)}. Your kiosks keep working with the appeals they have.
            </p>
          )}
          {sync.problem === 'old' && (
            <p className="note-danger shared-note">Update OpenMasjid Donations. This version can’t share its amounts, so your kiosks keep the appeals they had.</p>
          )}
          <AppealsWarnings data={data} reload={reload} />
        </>
      )}
      {err && !preview && <ResultLine ok={false}>{err}</ResultLine>}

      <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap', marginBlockStart: '0.6rem' }}>
        {source === 'local' ? (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            aria-disabled={!!busy}
            onClick={() => void run('preview', async () => setPreview(await previewAppeals()))}
          >
            {busy === 'preview' ? 'Asking OpenMasjid Donations…' : 'Use appeals from OpenMasjid Donations'}
          </button>
        ) : leaving ? (
          <>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              aria-disabled={!!busy}
              onClick={() =>
                void run('back', async () => {
                  await setAppealsSource({ source: 'local' });
                  await reload();
                  setLeaving(false);
                })
              }
            >
              {busy === 'back' ? 'Switching…' : 'Yes, show Kiosk’s own appeals'}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setLeaving(false)} disabled={!!busy} autoFocus>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              aria-disabled={!!busy}
              onClick={() =>
                void run('check', async () => {
                  await syncAppeals();
                  await reload();
                })
              }
            >
              {busy === 'check' ? 'Checking…' : 'Check now'}
            </button>
            <button ref={leaveRef} type="button" className="btn btn--ghost btn--sm" onClick={() => setLeaving(true)}>
              Use Kiosk’s own appeals
            </button>
          </>
        )}
      </div>

      {preview && (
        <PreviewModal
          preview={preview}
          currency={data.currency}
          busy={busy === 'switch'}
          err={err}
          onClose={() => {
            setPreview(null);
            setErr('');
          }}
          onConfirm={(mainId, copy) =>
            void run('switch', async () => {
              await setAppealsSource({ source: 'donations', mainId, copy });
              await reload();
              setPreview(null);
            })
          }
        />
      )}
    </section>
  );
}

function PreviewModal({
  preview,
  currency,
  busy,
  err,
  onClose,
  onConfirm,
}: {
  preview: AppealsPreview;
  currency: string;
  busy: boolean;
  err: string;
  onClose: () => void;
  onConfirm: (mainId: string, copy: Record<string, string>) => void;
}) {
  const ready = preview.appeals.filter((c) => !c.shared?.hold);
  const own = preview.own.filter((c) => c.type !== 'tuition');
  const [main, setMain] = useState(ready[0]?.id ?? '');
  const [copy, setCopy] = useState<Record<string, string>>({});
  return (
    <Modal titleId="shared-title" onClose={() => !busy && onClose()}>
      <div className="modal-head">
        <div className="card-head__main">
          <h2 className="section-title-inline" id="shared-title">Use appeals from OpenMasjid Donations?</h2>
          <p className="muted">
            Your kiosks will show these instead of your own. Names, amounts and fees are then changed in OpenMasjid Donations; colors, kiosks and the main appeal stay here.
          </p>
        </div>
      </div>
      <div className="modal-body">
        <TestModeText theirs={preview.theirTestMode} ours={preview.testMode} />
        <ul className="shared-list">
          {preview.appeals.map((c) => (
            <li key={c.id} className="glass-inset shared-row">
              <div>
                <strong><bdi>{c.title}</bdi></strong> {c.type === 'zakat' && <span className="status-pill">Zakat</span>}
                <p className="hint">{amounts(c, currency)}</p>
                {c.shared?.hold === 'account' && (
                  <p className="hint">Stays off your kiosks until you choose its Stripe account here: OpenMasjid Donations uses one that isn’t your card readers’, or that we can’t check.</p>
                )}
                {c.shared?.hold === 'amounts' && <p className="hint">Stays off your kiosks: it has no amount a donor could give.</p>}
              </div>
              {own.length > 0 && (
                <div className="field">
                  <label className="label" htmlFor={`copy-${c.id}`}>Look and kiosks</label>
                  <select
                    id={`copy-${c.id}`}
                    className="input"
                    value={copy[c.id] ?? ''}
                    onChange={(e) => setCopy(({ [c.id]: _, ...rest }) => (e.target.value ? { ...rest, [c.id]: e.target.value } : rest))}
                  >
                    <option value="">Start fresh</option>
                    {own.map((o) => (
                      <option key={o.id} value={o.id}>Copy from “{o.title}”</option>
                    ))}
                  </select>
                </div>
              )}
            </li>
          ))}
        </ul>
        {ready.length > 0 && (
          <div className="field">
            <label className="label" htmlFor="shared-main">Main appeal</label>
            <select id="shared-main" className="input" value={main} onChange={(e) => setMain(e.target.value)}>
              {ready.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
            <p className="hint">The one every kiosk shows first.</p>
          </div>
        )}
        <p className="hint">Past donations and monthly plans don’t change. A tuition appeal you made here stays on the kiosks.</p>
        {err && <ResultLine ok={false}>{err}</ResultLine>}
        <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end', marginBlockStart: '0.8rem' }}>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn--primary btn--sm" aria-disabled={busy} onClick={() => onConfirm(main, copy)}>
            {busy ? 'Switching…' : 'Use these appeals'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Above a shared appeal's fields: where the greyed-out ones are changed. */
export function EditedThere({ appealId }: { appealId: string }) {
  return (
    <p className="note">
      <span>
        This appeal comes from OpenMasjid Donations. Its name, words, amounts, type and fees are changed there; the rest is yours to set here.{' '}
        <OutLink href={donationsHref(appealId)}>Edit it in OpenMasjid Donations</OutLink>
      </span>
    </p>
  );
}
