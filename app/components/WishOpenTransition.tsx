"use client";

import {
  useEffect,
  useRef,
  type CSSProperties,
} from "react";

import type { WishKind } from "../lib/tree-wish-manager";
import {
  WISH_OPEN_TRANSITION_SPECS,
  normalizeWishOpenTarget,
  shouldAttemptWishOpenAudio,
  wishOpenParticleMotion,
  wishOpenTransitionDuration,
  type WishOpenTransitionTarget,
} from "../lib/wish-open-transition";

export type WishOpenTransitionProps = {
  kind: WishKind;
  target: WishOpenTransitionTarget;
  onComplete: () => void;
  muted?: boolean;
};

function particleStyle(
  kind: Extract<WishKind, "blossom" | "golden" | "lantern">,
  index: number,
): CSSProperties {
  const motion = wishOpenParticleMotion(kind, index);
  return {
    "--wish-open-angle": `${motion.angleDeg}deg`,
    "--wish-open-distance": `${motion.distancePx}px`,
    "--wish-open-travel": `-${motion.distancePx}px`,
    "--wish-open-travel-x": `${motion.travelXPx}px`,
    "--wish-open-travel-y": `${motion.travelYPx}px`,
    "--wish-open-curve-x": `${motion.curveXPx}px`,
    "--wish-open-curve-y": `${motion.curveYPx}px`,
    "--wish-open-delay": `${motion.delayMs}ms`,
    "--wish-open-size": `${motion.sizePx}px`,
  } as CSSProperties;
}

function pageSoundIsMuted(explicitMuted: boolean): boolean {
  if (explicitMuted || typeof document === "undefined") return explicitMuted;
  const preference = document.documentElement.dataset.wishSound;
  return preference === "muted" || preference === "off";
}

function playWishOpenTone(
  kind: Extract<WishKind, "golden" | "red-knot">,
  explicitMuted: boolean,
): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return () => undefined;
  const userActivated = navigator.userActivation?.isActive === true;
  if (!shouldAttemptWishOpenAudio({
    kind,
    muted: pageSoundIsMuted(explicitMuted),
    userActivated,
  })) return () => undefined;

  const audioWindow = window as typeof window & { webkitAudioContext?: typeof AudioContext };
  const AudioContextClass = window.AudioContext ?? audioWindow.webkitAudioContext;
  if (!AudioContextClass) return () => undefined;

  let context: AudioContext | null = null;
  let oscillator: OscillatorNode | null = null;
  let cancelled = false;
  try {
    context = new AudioContextClass();
    oscillator = context.createOscillator();
    const gain = context.createGain();
    const startedAt = context.currentTime;
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(kind === "red-knot" ? 430 : 640, startedAt);
    oscillator.frequency.exponentialRampToValueAtTime(kind === "red-knot" ? 690 : 1120, startedAt + .26);
    gain.gain.setValueAtTime(.0001, startedAt);
    gain.gain.exponentialRampToValueAtTime(kind === "red-knot" ? .035 : .052, startedAt + .025);
    gain.gain.exponentialRampToValueAtTime(.0001, startedAt + (kind === "red-knot" ? .27 : .34));
    oscillator.connect(gain);
    gain.connect(context.destination);

    const start = () => {
      if (cancelled || !context || !oscillator) return;
      oscillator.start();
      oscillator.stop(context.currentTime + (kind === "red-knot" ? .28 : .35));
      oscillator.onended = () => {
        if (context?.state !== "closed") void context?.close().catch(() => undefined);
      };
    };
    if (context.state === "suspended") {
      void context.resume().then(start).catch(() => context?.close().catch(() => undefined));
    } else {
      start();
    }
  } catch {
    if (context?.state !== "closed") void context?.close().catch(() => undefined);
  }

  return () => {
    cancelled = true;
    if (context?.state !== "closed") void context?.close().catch(() => undefined);
  };
}

function BlossomOpenTransition() {
  return <>
    <span className="wish-open-origin" />
    <span className="wish-open-particles" aria-hidden="true">
      {Array.from({ length: WISH_OPEN_TRANSITION_SPECS.blossom.desktopParticleCount }, (_, index) =>
        <i className="wish-open-particle" key={index} style={particleStyle("blossom", index)} />)}
    </span>
  </>;
}

function GoldenOpenTransition() {
  return <>
    <span className="wish-open-golden-vignette" />
    <span className="wish-open-golden-ring" />
    <span className="wish-open-particles" aria-hidden="true">
      {Array.from({ length: WISH_OPEN_TRANSITION_SPECS.golden.desktopParticleCount }, (_, index) =>
        <i
          className={`wish-open-particle ${index % 3 === 0 ? "is-foil" : "is-stardust"}`}
          key={index}
          style={particleStyle("golden", index)}
        />)}
    </span>
  </>;
}

function RedKnotOpenTransition() {
  return <>
    <span className="wish-open-red-cinnabar" />
    <span className="wish-open-red-jade" />
    <span className="wish-open-red-tracks" aria-hidden="true">
      {Array.from({ length: WISH_OPEN_TRANSITION_SPECS["red-knot"].trackCount }, (_, index) =>
        <i className={`wish-open-red-track is-track-${index + 1}`} key={index} />)}
    </span>
  </>;
}

function LanternOpenTransition() {
  return <>
    <span className="wish-open-lantern-source" />
    <span className="wish-open-lantern-ring" />
    <span className="wish-open-particles" aria-hidden="true">
      {Array.from({ length: WISH_OPEN_TRANSITION_SPECS.lantern.desktopParticleCount }, (_, index) =>
        <i className="wish-open-particle" key={index} style={particleStyle("lantern", index)} />)}
    </span>
  </>;
}

export default function WishOpenTransition({
  kind,
  target,
  onComplete,
  muted = false,
}: WishOpenTransitionProps) {
  const onCompleteRef = useRef(onComplete);
  const completedRef = useRef(false);
  const normalizedTarget = normalizeWishOpenTarget(target);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    if (kind !== "golden" && kind !== "red-knot") return undefined;
    return playWishOpenTone(kind, muted);
  }, [kind, muted]);

  useEffect(() => {
    completedRef.current = false;
    const finish = () => {
      if (completedRef.current) return;
      completedRef.current = true;
      onCompleteRef.current();
    };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      const frame = window.requestAnimationFrame(finish);
      return () => window.cancelAnimationFrame(frame);
    }
    const timer = window.setTimeout(finish, wishOpenTransitionDuration(kind));
    return () => window.clearTimeout(timer);
  }, [kind, normalizedTarget.x, normalizedTarget.y]);

  const style = {
    "--wish-open-x": `${normalizedTarget.x}px`,
    "--wish-open-y": `${normalizedTarget.y}px`,
  } as CSSProperties;

  return <div
    className={`wish-open-transition is-${kind}`}
    data-wish-kind={kind}
    style={style}
    aria-hidden="true"
  >
    {kind === "blossom"
      ? <BlossomOpenTransition />
      : kind === "golden"
        ? <GoldenOpenTransition />
        : kind === "red-knot"
          ? <RedKnotOpenTransition />
          : <LanternOpenTransition />}
  </div>;
}
