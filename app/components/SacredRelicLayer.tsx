"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import type { TreeSceneGeometry } from "./PeachTreeCanvas";
import {
  SACRED_RELICS,
  SacredRelicManager,
  type SacredRelicPhaseExecution,
} from "../lib/sacred-relic-manager";
import type {
  SacredRelicId,
  TreeWishEvent,
  TreeWishSlot,
  WishKind,
} from "../lib/tree-wish-manager";

export type { SacredRelicId } from "../lib/tree-wish-manager";

export type SacredRelicEventBatch = {
  id: number;
  events: readonly TreeWishEvent[];
};

type SacredRelicLayerProps = {
  expandedRelic?: SacredRelicId | null;
  geometry?: TreeSceneGeometry | null;
  eventBatch?: SacredRelicEventBatch | null;
  onOpen: (relic: SacredRelicId, source: HTMLButtonElement) => void;
};

const GOLD_PARTICLES = Array.from({ length: 28 }, (_, index) => ({
  x: (index * 37 + 11) % 100,
  delay: (index % 7) * 0.08,
  drift: ((index * 19) % 41) - 20,
  size: 2 + (index % 5),
}));

const STREAM_SPARKS = Array.from({ length: 7 }, (_, index) => index);
const RELIC_SIZE: Record<SacredRelicId, number> = {
  flower: 154,
  mirror: 172,
  lantern: 158,
};

function relicPoint(execution: SacredRelicPhaseExecution) {
  return {
    x: execution.relic.position.leftPercent * 10,
    y: execution.relic.position.topPercent * 9,
  };
}

function pathBetween(
  from: Pick<TreeWishSlot, "x" | "y">,
  to: Pick<TreeWishSlot, "x" | "y">,
  relicId: SacredRelicId,
) {
  const direction = to.x >= from.x ? 1 : -1;
  const lift = relicId === "mirror" ? 94 : relicId === "lantern" ? 128 : 154;
  const c1x = from.x + direction * Math.max(56, Math.abs(to.x - from.x) * 0.32);
  const c2x = to.x - direction * Math.max(42, Math.abs(to.x - from.x) * 0.25);
  const c1y = Math.min(from.y, to.y) - lift;
  const c2y = Math.max(34, to.y - lift * 0.42);
  return `path("M ${from.x} ${from.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${to.x} ${to.y}")`;
}

function streamKind(
  event: TreeWishEvent,
  phase: SacredRelicPhaseExecution["phase"],
): WishKind {
  return phase === "arrive"
    ? event.incomingKind ?? event.outgoingKind ?? event.kind
    : event.outgoingKind ?? event.incomingKind ?? event.kind;
}

export default function SacredRelicLayer({
  expandedRelic = null,
  geometry = null,
  eventBatch = null,
  onOpen,
}: SacredRelicLayerProps) {
  const mountedRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);
  const queuedEventIdsRef = useRef(new Set<string>());
  const [activeExecution, setActiveExecution] = useState<SacredRelicPhaseExecution | null>(null);
  const [activatedRelic, setActivatedRelic] = useState<SacredRelicId | null>(null);
  const [concealedHandoffs, setConcealedHandoffs] = useState<readonly TreeWishEvent[]>([]);
  const managerRef = useRef<SacredRelicManager | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const queuedEventIds = queuedEventIdsRef.current;
    const manager = new SacredRelicManager({
      reducedMotion: () => typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      onPhase(execution) {
        if (mountedRef.current && managerRef.current === manager) {
          setActiveExecution(execution);
          if (execution.phase === "arrive") {
            setConcealedHandoffs((current) =>
              current.filter((event) => event.eventId !== execution.event.eventId)
            );
          }
        }
      },
    });
    managerRef.current = manager;
    return () => {
      mountedRef.current = false;
      if (managerRef.current === manager) managerRef.current = null;
      queuedEventIds.clear();
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!eventBatch?.events.length) return;
    const manager = managerRef.current;
    if (!manager) return;
    const newEvents = eventBatch.events.filter((event) => {
      if (queuedEventIdsRef.current.has(event.eventId)) return false;
      queuedEventIdsRef.current.add(event.eventId);
      return true;
    });
    if (!newEvents.length) return;
    const concealed = newEvents.filter((event) => event.absorbs && event.incomingSlot);
    if (concealed.length) {
      const concealedIds = new Set(concealed.map((event) => event.eventId));
      setConcealedHandoffs((current) => [
        ...current.filter((event) => !concealedIds.has(event.eventId)),
        ...concealed,
      ]);
    }
    void manager.enqueueAll(newEvents).finally(() => {
      if (mountedRef.current && managerRef.current === manager && manager.isIdle) {
        setActiveExecution(null);
      }
    });
  }, [eventBatch]);

  const sceneStyle = geometry
    ? ({
        left: geometry.left,
        top: geometry.top,
        width: geometry.width,
        height: geometry.height,
        transform: `scale(${geometry.scale})`,
      } satisfies CSSProperties)
    : undefined;
  const activeEvent = activeExecution?.event ?? null;
  const activePhase = activeExecution?.phase ?? null;
  const activeRelicId = activeExecution?.relic.id ?? null;
  const activeRelicPoint = activeExecution ? relicPoint(activeExecution) : null;
  const isGoldenArrival = activePhase === "arrive" && activeEvent?.incomingKind === "golden";
  const isGoldenDawn = activePhase === "absorb" && activeEvent?.goldenDeparture;

  let streamPath: string | null = null;
  if (activeExecution && activeRelicPoint) {
    if (activePhase === "leave" && activeEvent?.outgoingSlot) {
      streamPath = pathBetween(activeEvent.outgoingSlot, activeRelicPoint, activeRelicId ?? "flower");
    } else if (activePhase === "arrive" && activeEvent?.incomingSlot) {
      streamPath = pathBetween(activeRelicPoint, activeEvent.incomingSlot, activeRelicId ?? "flower");
    }
  }

  const activateRelic = (relic: SacredRelicId, source: HTMLButtonElement) => {
    setActivatedRelic(relic);
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      if (mountedRef.current) setActivatedRelic(null);
    }, 720);
    onOpen(relic, source);
  };

  return (
    <div
      className={`sacred-relic-layer${geometry ? " is-positioned" : ""}`}
      aria-label="三大心愿归宿圣物"
    >
      {(isGoldenArrival || isGoldenDawn) ? (
        <div
          className={`sacred-golden-page-effect${isGoldenDawn ? " is-dawn" : " is-arrival"}`}
          aria-hidden="true"
          key={`${activeEvent?.eventId}-${activePhase}`}
        >
          <span className="sacred-golden-vortex" />
          {GOLD_PARTICLES.map((particle, index) => (
            <i
              key={index}
              style={{
                "--gold-x": `${particle.x}%`,
                "--gold-delay": `${particle.delay}s`,
                "--gold-drift": `${particle.drift}px`,
                "--gold-size": `${particle.size}px`,
              } as CSSProperties}
            />
          ))}
        </div>
      ) : null}

      <div className="sacred-relic-veil-scene" style={sceneStyle} aria-hidden="true">
        {concealedHandoffs.map((event) => event.incomingSlot ? (
          <span
            className={`sacred-slot-veil is-${event.incomingKind ?? event.kind}`}
            key={event.eventId}
            aria-hidden="true"
            style={{ left: event.incomingSlot.x, top: event.incomingSlot.y }}
          />
        ) : null)}
      </div>

      <div className="sacred-relic-scene" style={sceneStyle}>
        {SACRED_RELICS.map((relic) => {
          const isAbsorbing = activeRelicId === relic.id && activePhase === "absorb";
          const isReceiving = activeRelicId === relic.id && activePhase === "leave";
          const isArriving = activeRelicId === relic.id && activePhase === "arrive";
          const isActivated = activatedRelic === relic.id;
          return (
            <button
              className={`sacred-relic sacred-relic--${relic.id}${isAbsorbing ? " is-absorbing" : ""}${isReceiving ? " is-receiving" : ""}${isArriving ? " is-arriving" : ""}${isActivated ? " is-activated" : ""}`}
              data-relic={relic.id}
              key={relic.id}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={expandedRelic === relic.id}
              aria-label={`打开${relic.name}·${relic.epithet}的${relic.book}`}
              style={{
                "--relic-left": `${relic.position.leftPercent}%`,
                "--relic-top": `${relic.position.topPercent}%`,
                "--relic-size": `${RELIC_SIZE[relic.id]}px`,
              } as CSSProperties}
              onClick={(event) => activateRelic(relic.id, event.currentTarget)}
            >
              <span className="sacred-relic-aura" aria-hidden="true" />
              <span className="sacred-relic-ripple" aria-hidden="true" />
              <span className="sacred-relic-image" aria-hidden="true" />
              {isAbsorbing ? <span className="sacred-relic-plus" aria-hidden="true">+1</span> : null}
              <span className="sacred-relic-copy">
                <small>{relic.name} · {relic.epithet}</small>
                <strong>{relic.book}</strong>
              </span>
            </button>
          );
        })}

        {activeExecution && activePhase && streamPath ? (
          <div
            className={`sacred-handoff is-${activePhase} is-${streamKind(activeExecution.event, activePhase)} is-${activeExecution.relic.id}`}
            key={`${activeExecution.event.eventId}-${activePhase}-${activeExecution.startedAt}`}
            aria-hidden="true"
          >
            <span
              className="sacred-handoff-stream"
              style={{ offsetPath: streamPath } as CSSProperties}
            />
            {STREAM_SPARKS.map((spark) => (
              <i
                className="sacred-handoff-spark"
                key={spark}
                style={{
                  offsetPath: streamPath,
                  "--spark-delay": `${spark * -0.065}s`,
                  "--spark-scale": String(0.68 + (spark % 3) * 0.22),
                } as CSSProperties}
              />
            ))}
            {activePhase === "arrive" && activeEvent?.incomingSlot ? (
              <span
                className="sacred-arrival-bloom"
                style={{
                  left: activeEvent.incomingSlot.x,
                  top: activeEvent.incomingSlot.y,
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
