// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * A kiosk's screen, seen and controlled from Admin → Devices.
 *
 * The tablet decides what may be seen and touched (RemoteScreen.kt); this draws what it sends and passes
 * on what the admin does. Each picture has a number, and a tap names the one it was aimed at, so the
 * tablet can drop a tap whose screen has already gone.
 */
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ChevronsUp, Home, PlugZap, RotateCcw, Settings, SquareStack } from 'lucide-react';
import {
  ApiError,
  endRemoteScreen,
  errorText,
  remoteInput,
  remoteView,
  startRemoteScreen,
  type Device,
  type RemoteAction,
  type RemoteInput,
  type RemoteView,
} from './api';
import { Modal } from './modal';
import { onPicture } from './remoteMap';
import { ResultLine } from './ui';

const IDLE_MS = 5 * 60_000;
/** A press that moved less than this many pixels is a tap. */
const TAP_SLOP = 8;

const ENDED: Record<string, string> = {
  disconnected: 'Disconnected.',
  idle: 'Disconnected, because nothing was pressed for 5 minutes.',
  viewer_lost: 'Disconnected, because this page lost touch with the kiosk app for a while.',
  tablet_lost: 'The kiosk stopped answering. Check that it’s switched on and connected to the internet.',
  taken_over: 'Someone else took over this kiosk’s screen.',
  kiosk_removed: 'This kiosk was removed.',
  switched_off: 'Remote screen was switched off on the Devices page.',
};

const ACTIONS: { action: RemoteAction; label: string; icon: typeof Home; flip?: boolean }[] = [
  { action: 'back', label: 'Back', icon: ArrowLeft, flip: true },
  { action: 'home', label: 'Home', icon: Home },
  { action: 'recents', label: 'Recent apps', icon: SquareStack },
  { action: 'shade', label: 'Close shade', icon: ChevronsUp },
  { action: 'settings', label: 'Kiosk Settings', icon: Settings },
  { action: 'return', label: 'Return to kiosk', icon: RotateCcw },
];

export function RemoteScreenModal({ device, onClose }: { device: Device; onClose: () => void }) {
  const titleId = useId();
  const headRef = useRef<HTMLHeadingElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [attempt, setAttempt] = useState({ n: 0, takeOver: false });
  const [session, setSession] = useState('');
  const [busyWith, setBusyWith] = useState('');
  /** Why there is no session (any more), in words. */
  const [over, setOver] = useState('');
  const [state, setState] = useState<RemoteView['state']>('connecting');
  const [reconnecting, setReconnecting] = useState(false);
  const [inputErr, setInputErr] = useState('');
  const [rate, setRate] = useState(0);
  const [idleLeft, setIdleLeft] = useState(IDLE_MS);
  /** The picture on the canvas, when the last ones came, and when the session runs out. */
  const shown = useRef({ picture: 0, rotation: 0, times: [] as number[], idleAt: 0 });

  useEffect(() => {
    let alive = true;
    let mine = '';
    let waiting: AbortController | null = null;
    shown.current = { picture: 0, rotation: 0, times: [], idleAt: Date.now() + IDLE_MS };
    setSession('');
    setBusyWith('');
    setOver('');
    setState('connecting');
    setReconnecting(false);
    setInputErr('');

    const finish = (why: string) => {
      wipe(canvasRef.current);
      mine = '';
      setSession('');
      setOver(why);
    };

    const watch = async () => {
      let after = 0;
      while (alive && mine) {
        waiting = new AbortController();
        // The server answers within 10 seconds, with or without news.
        const giveUp = setTimeout(() => waiting?.abort(), 15_000);
        try {
          const { about, jpeg } = await remoteView(device.id, mine, after, waiting.signal);
          const bitmap = jpeg && (await createImageBitmap(jpeg));
          if (!alive) return;
          setReconnecting(false);
          if (about.state === 'ended') return finish(ENDED[about.reason ?? ''] ?? 'The connection to the kiosk has ended.');
          after = about.seq;
          shown.current.idleAt = Date.now() + about.idleLeftMs;
          setState(about.state);
          if (about.state !== 'live') wipe(canvasRef.current);
          else if (bitmap) {
            draw(canvasRef.current, bitmap, about.rotation);
            shown.current.picture = about.picture;
            shown.current.rotation = about.rotation;
            shown.current.times.push(Date.now());
          }
        } catch (e) {
          if (!alive) return;
          if (e instanceof ApiError && e.status >= 400 && e.status < 500) return finish(errorText(e));
          setReconnecting(true);
          await new Promise((r) => setTimeout(r, 1000));
        } finally {
          clearTimeout(giveUp);
        }
      }
    };

    startRemoteScreen(device.id, attempt.takeOver)
      .then((r) => {
        if ('busy' in r) return alive ? setBusyWith(r.busy || 'Someone') : undefined;
        if (!alive) return endRemoteScreen(device.id, r.session);
        mine = r.session;
        setSession(mine);
        return watch();
      })
      .catch((e) => alive && finish(errorText(e)));

    return () => {
      alive = false;
      waiting?.abort();
      if (mine) endRemoteScreen(device.id, mine);
    };
  }, [device.id, attempt]);

  useEffect(() => {
    if (!session) return;
    const iv = setInterval(() => {
      const s = shown.current;
      s.times = s.times.filter((t) => Date.now() - t < 3000);
      setRate(s.times.length / 3);
      setIdleLeft(s.idleAt - Date.now());
    }, 1000);
    return () => clearInterval(iv);
  }, [session]);

  const again = (takeOver: boolean) => {
    headRef.current?.focus(); // the button that was pressed is about to go
    setAttempt((a) => ({ n: a.n + 1, takeOver }));
  };

  const send = (input: RemoteInput) => {
    if (!session) return;
    setInputErr('');
    shown.current.idleAt = Date.now() + IDLE_MS;
    setIdleLeft(IDLE_MS);
    remoteInput(device.id, session, input).catch((e) => setInputErr(errorText(e)));
  };

  const live = state === 'live' && !!session;
  const allowed = (a: RemoteAction) => live || (a === 'return' && !!session && state === 'paused_private');

  // Click = tap, press and move = swipe.
  const press = useRef<{ x: number; y: number; at: number; picture: number } | null>(null);
  const place = (cx: number, cy: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return onPicture((cx - r.left) / r.width, (cy - r.top) / r.height, shown.current.rotation);
  };
  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!live || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, at: Date.now(), picture: shown.current.picture };
  };
  const onUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const p = press.current;
    press.current = null;
    if (!p || !live || !p.picture) return;
    const from = place(p.x, p.y);
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < TAP_SLOP) return send({ kind: 'tap', picture: p.picture, ...from });
    const to = place(e.clientX, e.clientY);
    const ms = Math.min(1000, Math.max(50, Date.now() - p.at));
    send({ kind: 'drag', picture: p.picture, ...from, x2: to.x, y2: to.y, ms });
  };

  const name = device.name || 'Kiosk';
  const banner = over
    ? over
    : busyWith
      ? `${busyWith} is already connected to this kiosk’s screen.`
      : reconnecting
        ? 'Lost touch with the kiosk app. Trying again…'
        : state === 'connecting'
          ? 'Connecting… This can take up to 10 seconds.'
          : state === 'paused_for_payment'
            ? 'Paused: someone is using the kiosk. It comes back by itself.'
            : state === 'paused_private'
              ? 'This screen is private, so it isn’t shown. Press Return to kiosk to go back to the giving screen.'
              : '';

  return (
    <Modal titleId={titleId} onClose={onClose} initialFocus={headRef} className="modal--window modal--remote">
      <div className="modal-head">
        <div className="card-head__main">
          <h3 className="section-title-inline" id={titleId} ref={headRef} tabIndex={-1}>
            {name} — screen
          </h3>
          <p className="muted">
            {live && !reconnecting
              ? rate
                ? `Connected · ${rate < 1 ? 'less than 1 picture' : `${Math.round(rate)} picture${Math.round(rate) === 1 ? '' : 's'}`} a second`
                : 'Connected · nothing is moving on the screen'
              : over
                ? 'Not connected'
                : busyWith
                  ? 'In use'
                  : state === 'connecting' || reconnecting
                    ? 'Connecting…'
                    : 'Connected · paused'}
          </p>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
          <PlugZap size={14} aria-hidden="true" /> {session ? 'Disconnect' : 'Close'}
        </button>
      </div>

      <div className="remote-stage">
        <canvas
          ref={canvasRef}
          className="remote-screen"
          role="img"
          aria-label={`The screen of ${name}`}
          hidden={!live}
          onPointerDown={onDown}
          onPointerUp={onUp}
          onPointerCancel={() => (press.current = null)}
        />
        <div className={banner ? 'remote-banner' : 'sr-only'} role="status">
          {banner && <p>{banner}</p>}
          {!!busyWith && (
            <button type="button" className="btn btn--primary btn--sm" onClick={() => again(true)}>
              Take over
            </button>
          )}
          {!!over && (
            <button type="button" className="btn btn--primary btn--sm" onClick={() => again(false)}>
              Connect again
            </button>
          )}
        </div>
      </div>

      {!!session && idleLeft <= 30_000 && (
        <div className="note-amber remote-idle" role="alert">
          <span>Nothing has been pressed for a while, so this will disconnect in a moment.</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => send({ kind: 'stay' })}>
            Stay connected
          </button>
        </div>
      )}
      {inputErr && <ResultLine ok={false}>{inputErr}</ResultLine>}

      <div className="remote-actions" role="group" aria-label="Kiosk buttons">
        {ACTIONS.map(({ action, label, icon: Icon, flip }) => (
          <button
            key={action}
            type="button"
            className="btn btn--ghost btn--sm"
            aria-disabled={!allowed(action)}
            onClick={() => allowed(action) && send({ kind: 'action', picture: shown.current.picture, action })}
          >
            <Icon size={14} className={flip ? 'rtl-flip' : undefined} aria-hidden="true" /> {label}
          </button>
        ))}
      </div>
      <p className="hint">
        Click to tap, drag to swipe. Be careful with <strong>Wi-Fi</strong>: if you move the tablet to a network that doesn’t work, you lose it here
        and someone has to fix it at the tablet. Disconnecting puts the giving screen back and locks it.
      </p>
    </Modal>
  );
}

/** The tablet sends its real screen; a kiosk that draws itself turned is turned back for the viewer. */
function draw(canvas: HTMLCanvasElement | null, picture: ImageBitmap, rotation: number) {
  const ctx = canvas?.getContext('2d');
  if (canvas && ctx) {
    const side = rotation % 180 !== 0;
    canvas.width = side ? picture.height : picture.width;
    canvas.height = side ? picture.width : picture.height;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((-rotation * Math.PI) / 180);
    ctx.drawImage(picture, -picture.width / 2, -picture.height / 2);
  }
  picture.close();
}

function wipe(canvas: HTMLCanvasElement | null) {
  if (canvas) canvas.width = canvas.width; // setting it, even to itself, clears it
}
