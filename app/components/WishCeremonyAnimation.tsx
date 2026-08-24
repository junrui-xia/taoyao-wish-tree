"use client";

import {
  useEffect,
  useRef,
  type CSSProperties,
} from "react";

import type { WishScreenTarget } from "./PeachTreeCanvas";
import {
  isBlessingCeremonyKind,
  wishCeremonyDuration,
} from "../lib/wish-ceremony";
import type { WishKind } from "../lib/tree-wish-manager";

export type CeremonyWish = {
  id: string;
  text: string;
  kind: WishKind;
};

export type WishCeremonyAnimationProps = {
  ceremonyId: string;
  wish: CeremonyWish;
  target: WishScreenTarget;
  onComplete: (ceremonyId: string) => void;
};

const VORTEX_PETALS = Array.from({ length: 22 }, (_, index) => ({
  angle: index * (360 / 22),
  radius: 92 + (index % 5) * 24,
  delay: (index % 7) * 0.055,
  size: 7 + (index % 4) * 2,
}));

const RED_THREAD_PATHS = [
  "M -114 34 C -70 -96 66 -92 112 18 C 72 94 -64 104 -102 4",
  "M -104 -22 C -38 88 78 72 110 -42 C 34 -112 -70 -70 -94 42",
  "M -82 66 C 4 -104 96 -40 88 58 C 10 110 -88 46 -62 -52",
  "M -118 0 C -20 -68 74 -18 106 54 C 18 94 -78 50 -96 -44",
  "M -80 -64 C 8 -14 78 -90 110 8 C 68 78 -54 86 -104 18",
] as const;

const CUTOUT_SIZE = 384;
const cutoutImageDataPromises = new Map<string, Promise<ImageData | null>>();

function loadCutoutImageData(source: string): Promise<ImageData | null> {
  const cached = cutoutImageDataPromises.get(source);
  if (cached) return cached;
  const promise = new Promise<ImageData | null>((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      try {
        const workingCanvas = document.createElement("canvas");
        workingCanvas.width = CUTOUT_SIZE;
        workingCanvas.height = CUTOUT_SIZE;
        const context = workingCanvas.getContext("2d", { willReadFrequently: true });
        if (!context) {
          resolve(null);
          return;
        }
        context.drawImage(image, 0, 0, CUTOUT_SIZE, CUTOUT_SIZE);
        const imageData = context.getImageData(0, 0, CUTOUT_SIZE, CUTOUT_SIZE);
        const pixels = imageData.data;
        for (let offset = 0; offset < pixels.length; offset += 4) {
          const brightness = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
          const luminanceAlpha = brightness <= 4
            ? 0
            : brightness >= 38
              ? 255
              : Math.round(((brightness - 4) / 34) * 255);
          pixels[offset + 3] = Math.min(pixels[offset + 3], luminanceAlpha);
        }
        resolve(imageData);
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = source;
  }).then((imageData) => {
    if (!imageData) cutoutImageDataPromises.delete(source);
    return imageData;
  });
  cutoutImageDataPromises.set(source, promise);
  return promise;
}

export function preloadWishAssetCutout(source: string): void {
  void loadCutoutImageData(source);
}

export function WishAssetCutout({
  source,
  className,
}: {
  source: string;
  className: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    void loadCutoutImageData(source).then((imageData) => {
      if (cancelled || !imageData || !canvasRef.current) return;
      const canvas = canvasRef.current;
      canvas.width = imageData.width;
      canvas.height = imageData.height;
      canvas.getContext("2d")?.putImageData(imageData, 0, 0);
    });
    return () => { cancelled = true; };
  }, [source]);
  return <canvas
    ref={canvasRef}
    className={className}
    width={CUTOUT_SIZE}
    height={CUTOUT_SIZE}
    aria-hidden="true"
  />;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function ceremonyPath(target: WishScreenTarget, kind: WishKind): string {
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 720 : window.innerHeight;
  const startX = viewportWidth * 0.5;
  const startY = viewportHeight * (kind === "lantern" ? 0.58 : 0.56);
  const endX = finite(target.x, viewportWidth * 0.72);
  const endY = finite(target.y, viewportHeight * 0.3);
  const direction = endX >= startX ? 1 : -1;
  const controlOneX = startX - direction * viewportWidth * (kind === "lantern" ? 0.035 : 0.11);
  const controlOneY = startY - viewportHeight * (kind === "lantern" ? 0.18 : 0.12);
  const controlTwoX = endX + direction * viewportWidth * (kind === "lantern" ? 0.075 : 0.09);
  const controlTwoY = endY - viewportHeight * (kind === "lantern" ? 0.18 : 0.13);
  return [
    `M ${startX.toFixed(2)} ${startY.toFixed(2)}`,
    `C ${controlOneX.toFixed(2)} ${controlOneY.toFixed(2)}`,
    `${controlTwoX.toFixed(2)} ${controlTwoY.toFixed(2)}`,
    `${endX.toFixed(2)} ${endY.toFixed(2)}`,
  ].join(" ");
}

function targetStyle(target: WishScreenTarget): CSSProperties {
  return {
    "--wish-target-x": `${target.x}px`,
    "--wish-target-y": `${target.y}px`,
  } as CSSProperties;
}

function motionPathStyle(path: string): CSSProperties {
  return {
    offsetPath: `path("${path}")`,
    offsetRotate: "0deg",
  };
}

function FlowerCeremony({ wish }: { wish: CeremonyWish }) {
  return <>
    <div className="wish-petal-vortex">
      <span className="wish-vortex-halo" />
      {VORTEX_PETALS.map((petal, index) => <i
        className="wish-vortex-petal"
        key={`${petal.angle}-${index}`}
        style={{
          "--vortex-angle": `${petal.angle}deg`,
          "--vortex-radius": `${petal.radius}px`,
          "--vortex-delay": `${petal.delay}s`,
          "--vortex-size": `${petal.size}px`,
        } as CSSProperties}
      />)}
    </div>
    <div className="wish-letter wish-letter--flying">
      <span className="wish-letter-whisper">
        {wish.text.length > 20 ? `${wish.text.slice(0, 20)}…` : wish.text}
      </span>
      <span className="wish-letter-fold wish-letter-fold--left" />
      <span className="wish-letter-fold wish-letter-fold--right" />
      <span className="wish-letter-seal">愿</span>
    </div>
  </>;
}

function RedKnotCeremony({ wish, path }: { wish: CeremonyWish; path: string }) {
  return <>
    <span className="wish-ceremony-words is-red-knot">
      {wish.text.length > 18 ? `${wish.text.slice(0, 18)}…` : wish.text}
    </span>
    <svg className="wish-ceremony-red-weave" viewBox="-130 -120 260 240" aria-hidden="true">
      {RED_THREAD_PATHS.map((pathData, index) => <path
        className={`wish-ceremony-red-thread is-thread-${index + 1}`}
        d={pathData}
        key={pathData}
        pathLength="1"
      />)}
    </svg>
    <div className="wish-ceremony-motion is-red-knot" style={motionPathStyle(path)}>
      <span className="wish-ceremony-red-knot">
        <i className="wish-ceremony-red-aura" />
        <WishAssetCutout source="/visuals/taoyao-wish-red-knot.png" className="wish-ceremony-red-asset" />
        <i className="wish-ceremony-red-loop" />
      </span>
    </div>
    <span className="wish-ceremony-target-ripple is-red-knot" />
  </>;
}

function LanternCeremony({ wish, path }: { wish: CeremonyWish; path: string }) {
  return <>
    <span className="wish-ceremony-words is-lantern">
      {wish.text.length > 18 ? `${wish.text.slice(0, 18)}…` : wish.text}
    </span>
    <span className="wish-ceremony-fire-seed">
      <i className="wish-ceremony-flame-core" />
      {Array.from({ length: 8 }, (_, index) => <i
        className="wish-ceremony-spark"
        key={index}
        style={{ "--spark-index": index } as CSSProperties}
      />)}
    </span>
    <div className="wish-ceremony-motion is-lantern" style={motionPathStyle(path)}>
      <span className="wish-ceremony-lantern">
        <i className="wish-ceremony-lantern-wireframe" />
        <WishAssetCutout source="/visuals/taoyao-wish-lantern.png" className="wish-ceremony-lantern-asset" />
        <i className="wish-ceremony-lantern-flame" />
      </span>
    </div>
    <span className="wish-ceremony-fireflies" aria-hidden="true">
      {Array.from({ length: 8 }, (_, index) => <i
        key={index}
        style={{ "--firefly-index": index } as CSSProperties}
      />)}
    </span>
  </>;
}

export default function WishCeremonyAnimation({
  ceremonyId,
  wish,
  target,
  onComplete,
}: WishCeremonyAnimationProps) {
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    completedRef.current = false;
    const finish = () => {
      if (completedRef.current) return;
      completedRef.current = true;
      onCompleteRef.current(ceremonyId);
    };
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      const frame = window.requestAnimationFrame(finish);
      return () => window.cancelAnimationFrame(frame);
    }
    const timer = window.setTimeout(finish, wishCeremonyDuration(wish.kind));
    return () => window.clearTimeout(timer);
  }, [ceremonyId, wish.kind]);

  const path = ceremonyPath(target, wish.kind);
  const className = `wish-ceremony-layer is-${wish.kind}${isBlessingCeremonyKind(wish.kind) ? " is-blessing" : " is-flower"}`;
  return <div
    className={className}
    data-ceremony-id={ceremonyId}
    data-wish-kind={wish.kind}
    style={targetStyle(target)}
    aria-hidden="true"
  >
    {wish.kind === "red-knot"
      ? <RedKnotCeremony wish={wish} path={path} />
      : wish.kind === "lantern"
        ? <LanternCeremony wish={wish} path={path} />
        : <FlowerCeremony wish={wish} />}
  </div>;
}
