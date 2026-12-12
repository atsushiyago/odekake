import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toPng, toBlob } from 'html-to-image';
import type {
  PrintableGuide,
  StationGuide,
  WalkingRoute,
} from '../domain/types';
import { akabanebashiWalkingNetworkFixture } from '../data/fixtures/akabanebashi-walking-network';
import { akabanebashiStationMapFixture } from '../data/fixtures/akabanebashi-station-map';
import {
  loadedOedo2026IndoorDatasetByKey,
  loadedOedo2026IndoorDatasets,
  allIndoorDatasets,
  oedo2026StationAvailability,
  type IndoorStationDataset,
} from '../data/catalogs/oedo2026IndoorDatasets';
import { buildRegisteredStationMapCompressionContext } from '../data/stationMaps/registry';
import { buildVerifiedPathwayEnrichments } from '../data/verifiedPathwayCrosswalk';
import { withVerifiedPathwayEnrichment } from '../domain/verifiedPathwayEnrichment';
import {
  auditIndoorGraph,
  buildGtfsStationGuide,
  buildGtfsStationGuideFromRoute,
  buildIndoorGraph,
  buildVerifiedStationGuide,
  commonRouteSuffix,
  compactIndoorRouteSteps,
  findIndoorRoute,
  findRoutesFromPlatform,
  formatIndoorStep,
  platformOriginNodes,
  routePreferenceSupport,
  type IndoorGraph,
  type RoutePreference,
  type VerifiedIndoorRouteAnchor,
  type VerifiedStationGuideDetails,
} from '../domain/indoorRouting';
import {
  findBestElderlyRoute,
  formatElderlyRouteScore,
  MOBILITY_PROFILES,
  type ElderlyRouteScore,
  type MobilityProfileId,
} from '../domain/elderlyRouteScoring';
import { stationOfficialGuidanceByStationId } from '../data/stationOfficialGuidance';
import { buildHomeToGateGuideModel, type HomeToGateGuideModel } from '../domain/homeToGateGuide';
import {
  formatExitAction,
  formatExitLabel,
} from '../domain/paperLabels';
import { buildTrainJourneyPaperPresentation } from '../domain/trainJourneyPaperPresentation';
import { normalizeStationMapFacilities } from '../domain/stationMap';
import { buildWalkingNetworkGraph } from '../domain/walkingNetwork';
import type { ArrivalPlatformConnection } from '../domain/itineraryConnection';
import {
  resolveArrivalPlatform,
  resolveDeparturePlatform,
  type OfficialDeparturePlatformAssignment,
} from '../domain/itineraryConnection';
import type { RailJourneyQuery } from '../domain/railJourneySearch';
import { staticGtfsRailJourneyRepository } from '../data/repositories/staticGtfsRailJourneyRepository';
import { validateIndoorDatasets } from '../domain/indoorDatasetValidation';
import {
  fitOutdoorRouteGeometry,
  outdoorMapZoomForDistance,
  webMercatorPixel,
} from '../domain/outdoorMap';
import {
  outingCoursePresetById,
  oedoCoursePresets,
  jrEastCoursePresets,
  allCoursePresets as outingCoursePresets,
  type OutingCoursePreset,
} from '../data/coursePresets';
import {
  adjacentCourseIndex,
  isTextEntryTarget,
} from '../domain/courseNavigation';
import { AlternateExitPaper } from './AlternateExitPaper';
import {
  getStationExitGroups,
  isExitGroupMatchingPreferred,
  summarizeExitAccessibility,
} from '../domain/stationExitOptions';

/** Developer inquiry endpoint required by ODPT contest / API guidelines (swap to Google Form URL anytime). */
export const DEVELOPER_CONTACT_URL = 'https://github.com/atsushiyago/odekake/issues';

function WalkingMap() {
  return (
    <section className="walking-map" aria-label="徒歩概略地図">
      <div className="map-note">徒歩概略図（fixture・現地確認が必要）</div>
      <svg
        viewBox="0 0 620 300"
        role="img"
        aria-label="高座渋谷駅西口から大和市渋谷学習センターまでの概略図"
      >
        <path
          d="M90 210 C190 210 170 90 315 110 S420 220 535 85"
          fill="none"
          stroke="#d9d2c4"
          strokeWidth="34"
        />
        <path
          d="M90 210 C190 210 170 90 315 110 S420 220 535 85"
          fill="none"
          stroke="#226fd1"
          strokeWidth="9"
          strokeDasharray="14 9"
        />
        <circle cx="90" cy="210" r="22" fill="#135c38" />
        <circle cx="535" cy="85" r="22" fill="#d4482f" />
        <text x="48" y="260">
          高座渋谷駅 西口
        </text>
        <text x="430" y="43">
          大和市渋谷学習センター
        </text>
        <text x="240" y="185" fill="#333">
          交差点では案内表示を確認
        </text>
      </svg>
    </section>
  );
}

function DataStatusWarning({ guide }: { guide: PrintableGuide }) {
  const reasons = [
    guide.stationGuide.confidence !== 'verified' && '駅構内',
    guide.walkingRoute.confidence !== 'verified' && '徒歩経路',
  ].filter(Boolean);
  if (!reasons.length) return null;
  return (
    <aside className="paper-status">
      <b>検証用の案内です</b>
      <span>
        {reasons.join('・')}
        が未確認です。持ち歩き用には使わず、公式資料と現地確認を完了してください。
      </span>
    </aside>
  );
}

function PaperPreviewFrame({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const checkOverflow = () => {
      const paper = [
        ...(frameRef.current?.querySelectorAll<HTMLElement>('.paper') ?? []),
      ].find((node) => !node.closest('.pagination-measure'));
      setOverflow(
        Boolean(paper && paper.scrollHeight > paper.clientHeight + 1),
      );
    };
    checkOverflow();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(checkOverflow);
    const mutations =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver(checkOverflow);
    const paper = [
      ...(frameRef.current?.querySelectorAll<HTMLElement>('.paper') ?? []),
    ].find((node) => !node.closest('.pagination-measure'));
    if (paper && observer) observer.observe(paper);
    if (frameRef.current && mutations)
      mutations.observe(frameRef.current, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    window.addEventListener('resize', checkOverflow);
    const frame = window.requestAnimationFrame(checkOverflow);
    return () => {
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', checkOverflow);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={frameRef} className="preview-paper-frame">
      {children}
      {overflow && (
        <p className="paper-overflow-warning no-print" role="alert">
          {label}から内容がはみ出しています
        </p>
      )}
    </div>
  );
}

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OUTDOOR_MAP_VIEW = { width: 800, height: 560 };

function OutdoorRouteMap({
  route,
  fromLabel,
  toLabel,
}: {
  route: NonNullable<WalkingRoute['geometry']> & {
    from: [number, number];
    to: [number, number];
  };
  fromLabel: string;
  toLabel: string;
}) {
  const projection = fitOutdoorRouteGeometry(
    route.coordinates,
    outdoorMapZoomForDistance(route.distanceMeters),
    OUTDOOR_MAP_VIEW.width,
    OUTDOOR_MAP_VIEW.height,
  );
  const zoom = projection.zoom;
  const {
    centerPixel: [centerX, centerY],
  } = projection;
  const start = webMercatorPixel(route.from, zoom);
  const destination = webMercatorPixel(route.to, zoom);
  const tileX = Math.floor(centerX / 256),
    tileY = Math.floor(centerY / 256);
  const routePoints = projection.projected
    .map(([x, y]) => `${x},${y}`)
    .join(' ');
  const point = ([x, y]: readonly [number, number]) => ({
    x: x - centerX + OUTDOOR_MAP_VIEW.width / 2,
    y: y - centerY + OUTDOOR_MAP_VIEW.height / 2,
  });
  const startPoint = point(start),
    destinationPoint = point(destination);
  const destinationDiamond = `${destinationPoint.x},${destinationPoint.y - 22} ${destinationPoint.x + 22},${destinationPoint.y} ${destinationPoint.x},${destinationPoint.y + 22} ${destinationPoint.x - 22},${destinationPoint.y}`;
  return (
    <div
      className="outdoor-route-map"
      role="img"
      aria-label={`${fromLabel}から${toLabel}までの実地図と徒歩ルート`}
    >
      <div className="outdoor-map-tiles">
        {Array.from({ length: 5 }, (_, row) =>
          Array.from({ length: 5 }, (_, column) => {
            const x = tileX - 2 + column,
              y = tileY - 2 + row;
            return (
              <img
                key={`${x}-${y}`}
                src={OSM_TILE_URL.replace('{z}', String(zoom))
                  .replace('{x}', String(x))
                  .replace('{y}', String(y))}
                crossOrigin="anonymous"
                alt=""
                style={{
                  left: x * 256 - centerX + OUTDOOR_MAP_VIEW.width / 2,
                  top: y * 256 - centerY + OUTDOOR_MAP_VIEW.height / 2,
                }}
              />
            );
          }),
        )}
      </div>
      <svg
        viewBox={`0 0 ${OUTDOOR_MAP_VIEW.width} ${OUTDOOR_MAP_VIEW.height}`}
        preserveAspectRatio="none"
      >
        <polyline
          className="route-outline"
          points={routePoints}
          fill="none"
          stroke="#fff"
          strokeWidth="15"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          className="route-core"
          points={routePoints}
          fill="none"
          stroke="#d4482f"
          strokeWidth="8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          className="start-marker"
          cx={startPoint.x}
          cy={startPoint.y}
          r="18"
          fill="#135c38"
          stroke="#fff"
          strokeWidth="4"
        />
        <circle
          className="start-marker-core"
          cx={startPoint.x}
          cy={startPoint.y}
          r="6"
          fill="#fff"
        />
        <polygon
          className="goal-marker"
          points={destinationDiamond}
          fill="#d4482f"
          stroke="#fff"
          strokeWidth="4"
        />
        <circle
          className="goal-marker-core"
          cx={destinationPoint.x}
          cy={destinationPoint.y}
          r="6"
          fill="#fff"
        />
        <g className="outdoor-map-label start-label">
          <text x={startPoint.x} y={startPoint.y - 35}>
            出発　{fromLabel}
          </text>
        </g>
        <g className="outdoor-map-label destination">
          <text x={destinationPoint.x} y={destinationPoint.y + 47}>
            到着　{toLabel}
          </text>
        </g>
      </svg>
      <small className="outdoor-map-attribution">
        © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>　／　地図：OpenStreetMap
      </small>
    </div>
  );
}

function FrontPage({
  guide,
  slowWalking,
}: {
  guide: PrintableGuide;
  slowWalking: boolean;
}) {
  const leg = guide.trip.legs[0];
  return (
    <article className="paper front-page">
      <header>
        <span>おでかけ紙　表</span>
        <span>{guide.trip.serviceDate}</span>
      </header>
      <DataStatusWarning guide={guide} />
      <h1>
        今日は
        <br />
        {guide.trip.destinationLabel}へ
      </h1>
      <div className="goal">
        着きたい時刻　<strong>{guide.trip.arriveBy}</strong>
      </div>
      <section className="action">
        <b>1. 家を出る</b>
        <strong>{guide.trip.leaveHomeAt}</strong>
      </section>
      <section className="action">
        <b>2. 大和駅で</b>
        <strong>{leg.platform}</strong>
        <em>{leg.direction}</em>
      </section>
      <section className="action">
        <b>3. {leg.service}に乗る</b>
        <strong>{leg.boardAt}</strong>
        <em>
          {leg.from.name} → {leg.to.name}
        </em>
      </section>
      <section className="action">
        <b>4. 降りる駅</b>
        <strong>{leg.to.name}</strong>
        <em>{leg.alightAt}</em>
      </section>
      <section className="station">
        <h2>5. 駅の中では</h2>
        {guide.stationGuide.steps.map((step, index) => (
          <p key={step.id}>
            <span>{index + 1}</span>
            {step.instruction}
          </p>
        ))}
      </section>
      <section className="safe">
        <b>迷ったら</b>
        <p>{guide.stationGuide.safeAlternative}</p>
      </section>
    </article>
  );
}

function BackPage({
  guide,
  slowWalking,
}: {
  guide: PrintableGuide;
  slowWalking: boolean;
}) {
  const minutes = Math.ceil(
    guide.walkingRoute.baseMinutes *
      (slowWalking ? guide.walkingRoute.slowWalkingMultiplier : 1),
  );
  return (
    <article className="paper back-page">
      <DataStatusWarning guide={guide} />
      <h1>
        駅を出たら
        <br />
        学習センターまで歩く
      </h1>
      <div className="walk-time">
        ゆっくり歩いて <strong>約{minutes}分</strong>
        <small>（{guide.walkingRoute.distanceMeters}m・fixtureの目安）</small>
      </div>
      <WalkingMap />
      <section className="safe">
        <b>迷ったら</b>
        <p>
          近くの人やお店の人に「大和市渋谷学習センターはどこですか」と、この紙を見せて聞いてください。
        </p>
      </section>
    </article>
  );
}

interface PaginationBlock {
  id: string;
  node: ReactNode;
}
let currentPaginationRoute: WalkingRoute | undefined;

/** Paginates already-rendered paper blocks without changing their wording or font size. */
function PaginatedPaper({
  blocks,
  backExtra,
  keepSingleFrontPage,
  renderPage,
}: {
  blocks: PaginationBlock[];
  backExtra?: WalkingRoute;
  keepSingleFrontPage?: boolean;
  renderPage: (
    blocks: PaginationBlock[],
    extra?: WalkingRoute,
    back?: boolean,
    density?: 'normal' | 'compact' | 'ultra-compact',
  ) => ReactNode;
}) {
  const measureRef = useRef<HTMLDivElement>(null);
  const [frontCount, setFrontCount] = useState(blocks.length);
  const [density, setDensity] = useState<'normal' | 'compact' | 'ultra-compact'>('normal');
  useLayoutEffect(() => {
    const host = measureRef.current;
    if (!host) return;
    const measure = () => {
      const paper = host.querySelector<HTMLElement>('.paper');
      const measured = [
        ...host.querySelectorAll<HTMLElement>('[data-pagination-block]'),
      ];
      if (!paper || !measured.length || paper.clientHeight === 0) return;

      const countFitting = (d: 'normal' | 'compact' | 'ultra-compact') => {
        paper.classList.remove('density-compact', 'density-ultra-compact');
        if (d === 'compact') paper.classList.add('density-compact');
        if (d === 'ultra-compact') paper.classList.add('density-ultra-compact');
        const available =
          paper.clientHeight -
          (parseFloat(getComputedStyle(paper).paddingTop) +
            parseFloat(getComputedStyle(paper).paddingBottom) +
            12);
        let used = 0;
        let count = 0;
        for (const block of measured) {
          const height = block.getBoundingClientRect().height;
          if (count > 0 && used + height > available) break;
          used += height;
          count += 1;
        }
        if (paper.scrollHeight > paper.clientHeight && count === blocks.length)
          count = Math.max(
            1,
            Math.floor((blocks.length * paper.clientHeight) / paper.scrollHeight),
          );
        return Math.max(1, Math.min(blocks.length, count));
      };

      let count = countFitting('normal');
      let nextDensity: 'normal' | 'compact' | 'ultra-compact' = 'normal';
      if (keepSingleFrontPage && count < blocks.length) {
        count = countFitting('compact');
        nextDensity = 'compact';
        if (count < blocks.length) {
          count = countFitting('ultra-compact');
          nextDensity = 'ultra-compact';
        }
        count = blocks.length;
      }
      paper.classList.remove('density-compact', 'density-ultra-compact');
      setDensity(nextDensity);
      setFrontCount(count);
    };
    measure();
    const timer = window.setTimeout(measure, 100);
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(host);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [blocks, keepSingleFrontPage]);
  const front = blocks.slice(0, frontCount);
  const back = blocks.slice(frontCount);
  const mark = (items: PaginationBlock[]) =>
    items.map((item) => (
      <div key={item.id} data-pagination-block>
        {item.node}
      </div>
    ));
  return (
    <>
      <div ref={measureRef} className="pagination-measure" aria-hidden="true">
        <article className="paper arrival-station-paper front-page">
          {mark(blocks)}
        </article>
      </div>
      <PaperPreviewFrame label="A4表面">
        {renderPage(front, undefined, false, density)}
      </PaperPreviewFrame>
      <PaperPreviewFrame label="A4裏面">
        {renderPage(
          back.length
            ? back
            : [],
          backExtra,
          true,
          'normal',
        )}
      </PaperPreviewFrame>
    </>
  );
}

function IndoorStationPaper({
  paperModel,
  connection,
  departurePlatform,
  backRoute,
  backContent,
}: {
  paperModel: HomeToGateGuideModel;
  connection?: ArrivalPlatformConnection;
  departurePlatform?: OfficialDeparturePlatformAssignment;
  backRoute?: WalkingRoute;
  backContent?: ReactNode;
}) {
  const { guide: presentation, sections, arrivalFloorLabel: corroboratedFloor, carPositionLabel } = paperModel;
  const trainJourney = connection
    ? buildTrainJourneyPaperPresentation({
        stationGuide: presentation,
        arrivalConnection: connection,
        departurePlatform,
        carPositionLabel,
        verifiedArrivalFloorLabel: corroboratedFloor,
      })
    : undefined;
  const blocks: PaginationBlock[] = [];
  if (trainJourney)
    blocks.push({
      id: 'train',
      node: (
        <section className="arrival-train" aria-label="電車移動">
          <div className="train-leg-block train-departure-block">
            <div className={`train-station-heading train-departure-heading ${trainJourney.departure.stationName.length >= 7 ? 'train-heading-compact' : ''}`}>
              <span className="train-action-label">乗る</span>
              <strong className="train-station-name">{trainJourney.departure.stationName}</strong>
            </div>
            <span className="train-route-line train-departure-route">
              {trainJourney.departure.routeName}　{trainJourney.departure.headsign}行
            </span>
            {trainJourney.departure.platformLabel && (
              <strong className="train-platform-label train-departure-platform">
                {trainJourney.departure.platformLabel}
              </strong>
            )}
            {trainJourney.departure.carPositionLabel && (
              <span className="train-car-position train-departure-car">
                できれば{trainJourney.departure.carPositionLabel}
              </span>
            )}
          </div>
          <span className="train-arrow" aria-hidden="true">→</span>
          <div className="train-leg-block train-arrival-block">
            <div className={`train-station-heading train-arrival-heading ${trainJourney.arrival.stationName.length >= 7 ? 'train-heading-compact' : ''}`}>
              <span className="train-action-label">降りる</span>
              <strong className="train-station-name">{trainJourney.arrival.stationName}</strong>
            </div>
            <strong className="train-arrival-platform">
              {trainJourney.arrival.platformDisplayLabel}
            </strong>
          </div>
        </section>
      ),
    });
  if (presentation.exit)
    blocks.push({
      id: 'goal',
      node: (
        <p className="arrival-goal">
          目指す出口：<b>{formatExitLabel(presentation.exit)}</b>
        </p>
      ),
    });
  sections.forEach((section) =>
    section.steps.forEach(({ step, number }, index) =>
      blocks.push({
        id: `${section.id}-${step.id}`,
        node: (
          <section className="arrival-section">
            {index === 0 && <h2>{section.title}</h2>}
            <p>
              <span>{number}</span>
              {step.facility === 'exit'
                ? formatExitAction(presentation.exit)
                : step.instruction}
            </p>
          </section>
        ),
      }),
    ),
  );
  const renderPage = (
    pageBlocks: PaginationBlock[],
    extra?: WalkingRoute,
    back = false,
    density: 'normal' | 'compact' | 'ultra-compact' = 'normal',
  ) => {
    if (back && backContent) {
      return backContent;
    }
    const densityClass =
      density === 'compact'
        ? ' density-compact'
        : density === 'ultra-compact'
          ? ' density-ultra-compact'
          : '';
    return (
      <article className={`paper arrival-station-paper front-page${densityClass}`}>
        <div className="arrival-sections">
          {pageBlocks.map((block) => (
            <div key={block.id}>{block.node}</div>
          ))}
        </div>
        {extra && (
          <section className="pagination-outdoor">
            <OutdoorWalkingContent route={extra} />
          </section>
        )}
      </article>
    );
  };
  return (
    <PaginatedPaper
      blocks={blocks}
      backExtra={backRoute ?? currentPaginationRoute}
      keepSingleFrontPage={Boolean(backContent)}
      renderPage={renderPage}
    />
  );
}

/** Outdoor instructions retain their own destination-published provenance, separate from GTFS. */
function OutdoorWalkingContent({ route }: { route: WalkingRoute }) {
  const slowMinutes = Math.ceil(
    route.baseMinutes * route.slowWalkingMultiplier,
  );
  const geometry = route.geometry;
  return (
    <>
      <h1>
        {route.from.label}から
        <br />
        {route.to.label}まで歩く
      </h1>
      <div className="walk-time">
        <strong>ゆっくり歩いて 約{slowMinutes}分</strong>
      </div>
      {geometry ? (
        <OutdoorRouteMap
          route={{
            ...geometry,
            from: [route.from.longitude!, route.from.latitude!],
            to: [route.to.longitude!, route.to.latitude!],
          }}
          fromLabel={route.from.label}
          toLabel={route.to.label}
        />
      ) : (
        <section className="walking-route-map" aria-label="徒歩経路の概略">
          <div>{route.from.label}</div>
          <b>↓</b>
          <div className="walking-route-road">公式案内に沿って歩く</div>
          <b>↓</b>
          <div className="destination">{route.to.label}</div>
        </section>
      )}
    </>
  );
}

function OutdoorWalkingPaper({ route }: { route: WalkingRoute }) {
  return (
    <article className="paper walking-back-paper back-page">
      <OutdoorWalkingContent route={route} />
    </article>
  );
}

function ReviewerAnchorPanel({
  dataset,
  graph,
  onApplyToPaper,
}: {
  dataset: IndoorStationDataset;
  graph: IndoorGraph;
  onApplyToPaper?: (guide: StationGuide) => void;
}) {
  const platforms = [...graph.nodes.values()].filter(
    (node) => node.kind === 'platform',
  );
  const exits = [...graph.nodes.values()].filter(
    (node) => node.kind === 'entrance-exit',
  );
  const [platformId, setPlatformId] = useState(platforms[0]?.id ?? '');
  const origins = platformOriginNodes(graph, platformId);
  const [boardingAreaId, setBoardingAreaId] = useState(origins[0]?.id ?? '');
  const [exitNodeId, setExitNodeId] = useState(exits[0]?.id ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [anchor, setAnchor] = useState<
    Omit<
      VerifiedIndoorRouteAnchor,
      'stationId' | 'platformId' | 'boardingAreaId' | 'exitNodeId'
    >
  >({ verifiedBy: '', verifiedAt: '', evidenceUrl: '' });
  const [details, setDetails] = useState<VerifiedStationGuideDetails>({
    arrivalPlatformLabel: '',
    gateLabel: '',
    exitLabel: '',
    safeAlternative: '',
  });
  const storageKey = `odekake.indoor-review.${dataset.key}.v1`;
  useEffect(() => {
    try {
      const value = window.localStorage.getItem(storageKey);
      if (!value) return;
      const record = JSON.parse(value) as {
        anchor?: VerifiedIndoorRouteAnchor;
        details?: VerifiedStationGuideDetails;
      };
      if (
        !record.anchor ||
        !record.details ||
        record.anchor.stationId !== dataset.station.id
      )
        return;
      setPlatformId(record.anchor.platformId);
      setBoardingAreaId(record.anchor.boardingAreaId);
      setExitNodeId(record.anchor.exitNodeId);
      setAnchor({
        verifiedBy: record.anchor.verifiedBy,
        verifiedAt: record.anchor.verifiedAt,
        evidenceUrl: record.anchor.evidenceUrl,
      });
      setDetails(record.details);
      setConfirmed(true);
      setSaved(true);
    } catch {
      window.localStorage.removeItem(storageKey);
    }
  }, [dataset.station.id, storageKey]);
  useEffect(() => {
    if (!origins.some((origin) => origin.id === boardingAreaId))
      setBoardingAreaId(origins[0]?.id ?? '');
  }, [boardingAreaId, origins]);
  const result = useMemo(
    () =>
      !confirmed
        ? null
        : buildVerifiedStationGuide(
            graph,
            dataset.station,
            {
              stationId: dataset.station.id,
              platformId,
              boardingAreaId,
              exitNodeId,
              ...anchor,
            },
            details,
          ),
    [
      anchor,
      boardingAreaId,
      confirmed,
      dataset.station,
      details,
      exitNodeId,
      graph,
      platformId,
    ],
  );
  const markDirty = () => setSaved(false);
  const save = () => {
    if (!result?.ok) return;
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        anchor: {
          stationId: dataset.station.id,
          platformId,
          boardingAreaId,
          exitNodeId,
          ...anchor,
        },
        details,
      }),
    );
    setSaved(true);
  };
  const clear = () => {
    window.localStorage.removeItem(storageKey);
    setSaved(false);
  };
  return (
    <details className="review-panel">
      <summary>レビュー担当者用：確認済みアンカーを試す</summary>
      <p>
        公式根拠と現地確認を済ませた担当者だけが入力します。
        {saved
          ? ' このブラウザにレビュー記録を保存済みです。'
          : ' 未保存です。'}{' '}
        先頭の候補は便宜上の初期値であり、降車位置を示すものではありません。
      </p>
      <div className="review-fields">
        <label>
          ホーム
          <select
            value={platformId}
            onChange={(event) => {
              markDirty();
              setPlatformId(event.target.value);
            }}
          >
            {platforms.map((platform) => (
              <option key={platform.id} value={platform.id}>
                {platform.platformCode
                  ? `${platform.platformCode}番ホーム`
                  : platform.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          正確な乗降位置
          <select
            value={boardingAreaId}
            onChange={(event) => {
              markDirty();
              setBoardingAreaId(event.target.value);
            }}
          >
            {origins.map((origin) => (
              <option key={origin.id} value={origin.id}>
                {origin.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          出口
          <select
            value={exitNodeId}
            onChange={(event) => {
              markDirty();
              setExitNodeId(event.target.value);
            }}
          >
            {exits.map((exit) => (
              <option key={exit.id} value={exit.id}>
                {exit.name ?? exit.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          確認者
          <input
            value={anchor.verifiedBy}
            onChange={(event) => {
              markDirty();
              setAnchor({ ...anchor, verifiedBy: event.target.value });
            }}
          />
        </label>
        <label>
          確認日
          <input
            type="date"
            value={anchor.verifiedAt}
            onChange={(event) => {
              markDirty();
              setAnchor({ ...anchor, verifiedAt: event.target.value });
            }}
          />
        </label>
        <label>
          公式根拠URL
          <input
            type="url"
            value={anchor.evidenceUrl}
            onChange={(event) => {
              markDirty();
              setAnchor({ ...anchor, evidenceUrl: event.target.value });
            }}
          />
        </label>
        <label>
          紙のホーム表記
          <input
            value={details.arrivalPlatformLabel}
            onChange={(event) => {
              markDirty();
              setDetails({
                ...details,
                arrivalPlatformLabel: event.target.value,
              });
            }}
          />
        </label>
        <label>
          紙の改札表記
          <input
            value={details.gateLabel}
            onChange={(event) => {
              markDirty();
              setDetails({ ...details, gateLabel: event.target.value });
            }}
          />
        </label>
        <label>
          紙の出口表記
          <input
            value={details.exitLabel}
            onChange={(event) => {
              markDirty();
              setDetails({ ...details, exitLabel: event.target.value });
            }}
          />
        </label>
        <label className="wide">
          迷った場合の案内
          <input
            value={details.safeAlternative}
            onChange={(event) => {
              markDirty();
              setDetails({ ...details, safeAlternative: event.target.value });
            }}
          />
        </label>
      </div>
      <label className="review-check">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => {
            markDirty();
            setConfirmed(event.target.checked);
          }}
        />
        公式根拠と現地確認を完了したと、担当者として確認します。
      </label>
      {result &&
        (result.ok ? (
          <section className="review-guide-preview">
            <p className="review-ok">構造化StationGuideを生成しました。</p>
            <dl>
              <div>
                <dt>到着ホーム</dt>
                <dd>{result.guide.arrivalPlatform}</dd>
              </div>
              <div>
                <dt>改札</dt>
                <dd>{result.guide.gate}</dd>
              </div>
              <div>
                <dt>出口</dt>
                <dd>{result.guide.exit}</dd>
              </div>
            </dl>
            <ol>
              {result.guide.steps.map((step) => (
                <li key={step.id}>
                  {step.instruction}
                  <small>
                    {step.evidence?.source === 'gtfs-pathways'
                      ? ` 根拠: ${step.evidence.edgeIds?.join(', ')}`
                      : ' 根拠: 人手レビュー'}
                  </small>
                </li>
              ))}
            </ol>
            <div className="review-actions">
              {onApplyToPaper && (
                <button
                  type="button"
                  onClick={() => onApplyToPaper(result.guide)}
                >
                  A4プレビューへ反映
                </button>
              )}
              <button type="button" onClick={save}>
                このレビュー記録を保存
              </button>
              {saved && (
                <button type="button" onClick={clear}>
                  保存記録を削除
                </button>
              )}
            </div>
          </section>
        ) : (
          <p className="poc-unsupported">生成しません：{result.reason}</p>
        ))}
    </details>
  );
}

function IndoorPoc() {
  const [selectedKey, setSelectedKey] = useState(
    loadedOedo2026IndoorDatasets[0].key,
  );
  const [preference, setPreference] = useState<RoutePreference>('shortest');
  const dataset =
    loadedOedo2026IndoorDatasetByKey.get(selectedKey) ??
    loadedOedo2026IndoorDatasets[0];
  const graph = useMemo(() => buildIndoorGraph(dataset.gtfs), [dataset]);
  const audit = useMemo(
    () => auditIndoorGraph(dataset.gtfs, graph),
    [dataset, graph],
  );
  const platforms = [...graph.nodes.values()].filter(
    (node) => node.kind === 'platform',
  );
  const exits = [...graph.nodes.values()].filter(
    (node) => node.kind === 'entrance-exit',
  );
  const diagnosticPlatform = platforms[0];
  const diagnosticExit = exits[0];
  const preferenceSupport = routePreferenceSupport(preference);
  const platformOrigins = useMemo(
    () =>
      diagnosticPlatform
        ? platformOriginNodes(graph, diagnosticPlatform.id)
        : [],
    [diagnosticPlatform, graph],
  );
  const platformRoutes = useMemo(
    () =>
      preferenceSupport.supported && diagnosticPlatform && diagnosticExit
        ? findRoutesFromPlatform(
            graph,
            diagnosticPlatform.id,
            diagnosticExit.id,
            preference,
          )
        : [],
    [
      diagnosticExit,
      diagnosticPlatform,
      graph,
      preference,
      preferenceSupport.supported,
    ],
  );
  const sharedTail = useMemo(
    () => commonRouteSuffix(platformRoutes.map((candidate) => candidate.route)),
    [platformRoutes],
  );
  const validationRoute = useMemo(
    () =>
      preferenceSupport.supported && platformOrigins[0] && diagnosticExit
        ? findIndoorRoute(
            graph,
            platformOrigins[0].id,
            diagnosticExit.id,
            preference,
          )
        : null,
    [
      diagnosticExit,
      graph,
      platformOrigins,
      preference,
      preferenceSupport.supported,
    ],
  );
  const modes = Object.entries(
    graph.edges.reduce<Record<string, number>>(
      (counts, edge) => ({
        ...counts,
        [edge.movementType]: (counts[edge.movementType] ?? 0) + 1,
      }),
      {},
    ),
  );
  const isAkabanebashi = dataset.key === 'akabanebashi';
  const walkingNetwork = useMemo(
    () =>
      isAkabanebashi
        ? buildWalkingNetworkGraph(akabanebashiWalkingNetworkFixture)
        : null,
    [isAkabanebashi],
  );
  const stationMapFacilities = useMemo(
    () =>
      isAkabanebashi
        ? normalizeStationMapFacilities(akabanebashiStationMapFixture)
        : [],
    [isAkabanebashi],
  );
  const allValidation = useMemo(
    () => validateIndoorDatasets(loadedOedo2026IndoorDatasets),
    [],
  );
  const loadedCount = allValidation.filter((item) => item.loaded).length;
  const routedCount = allValidation.filter(
    (item) => item.routeGenerated,
  ).length;
  const failedRoutes = allValidation.filter((item) => !item.routeGenerated);
  return (
    <section className="indoor-poc no-print">
      <div>
        <p className="eyebrow">駅構内ルーティング PoC</p>
        <h2>{dataset.station.name}駅：共通GTFS-Pathwaysモデル</h2>
        <p>
          出典：{graph.source.name}（feed version {graph.source.feedVersion}、
          {graph.source.license}
          ）。実エッジだけを扱い、共通末尾に加えて候補経路で確認された改札イベントを
          provenance
          付きで保持します。正確な降車位置を起点にする案内は、別途レビューが必要です。
        </p>
      </div>
      <p className="network-note">
        <b>{loadedCount}/12駅 読込成功</b> ／{' '}
        <b>{routedCount}/12駅 ホーム→出口StationGuide生成成功</b>
        {failedRoutes.length
          ? ` ／ 未生成：${failedRoutes.map((item) => `${item.stationName}（${item.routeFailureReason}）`).join('、')}`
          : ''}
      </p>
      <label className="poc-control">
        検証する駅
        <select
          value={selectedKey}
          onChange={(event) => setSelectedKey(event.target.value)}
        >
          {oedo2026StationAvailability.map((station) => (
            <option
              key={station.key}
              value={station.key}
              disabled={!station.dataset}
            >
              {station.name}
              {station.dataset ? '（GTFS fixture取込済み）' : '（未取込）'}
            </option>
          ))}
        </select>
      </label>
      <div className="poc-stats">
        <span>
          <b>{graph.nodes.size}</b> GTFSノード
        </span>
        <span>
          <b>{dataset.gtfs.pathways.length}</b> GTFS原本経路
        </span>
        <span>
          <b>{graph.edges.length}</b> GTFS有向エッジ
        </span>
      </div>
      <label className="poc-control">
        検証する経路選好
        <select
          value={preference}
          onChange={(event) =>
            setPreference(event.target.value as RoutePreference)
          }
        >
          <option value="shortest">最短</option>
          <option value="avoid-stairs">階段を避ける</option>
          <option value="elevator-priority">エレベーター優先</option>
          <option value="wheelchair-accessible">車椅子対応</option>
        </select>
      </label>
      {!preferenceSupport.supported && (
        <p className="poc-unsupported">
          <b>探索しません。</b> {preferenceSupport.reason}
        </p>
      )}
      <p className="network-note">
        公開対象12駅のGTFS-Pathways
        fixtureを同じ登録簿から読み込んでいます。残りの駅も個別ロジックを追加せず、選択・グラフ生成・診断に同じ処理を使います。
      </p>
      {walkingNetwork && (
        <p className="network-note">
          赤羽橋駅だけは別途、歩行空間ネットワークfixture{' '}
          {akabanebashiWalkingNetworkFixture.nodes.length} ノード／
          {akabanebashiWalkingNetworkFixture.links.length}{' '}
          リンクも確認中です。GTFSとのID対応が未確認のため、グラフ結合はしません。
        </p>
      )}
      {stationMapFacilities.length > 0 && (
        <p className="network-note">
          赤羽橋駅の構内地図fixture設備POI：{stationMapFacilities.length}
          件。GTFSとのID対応が未確認のため、表示・確認用です。
        </p>
      )}
      <div className="poc-grid">
        <section>
          <h3>読み取れた経路種別</h3>
          <p>
            {modes
              .map(
                ([mode, count]) =>
                  `${({ walk: '通路', stairs: '階段', 'moving-walkway': '動く歩道', escalator: 'ES', elevator: 'EV', 'fare-gate': '改札', 'exit-gate': '退出改札' } as Record<string, string>)[mode]} ${count}`,
              )
              .join(' ／ ')}
          </p>
          <p>
            緯度・経度と階層は各ノードに保持します。方向表示は分岐・距離・地図空間の条件を満たす場合だけ生成し、それ以外は表示しません。
          </p>
        </section>
        <section className="poc-block">
          <h3>安全ゲート：ホーム起点</h3>
          <p>
            診断対象の
            {diagnosticPlatform?.platformCode
              ? `${diagnosticPlatform.platformCode}番ホーム`
              : 'ホーム'}
            には boarding area が {platformOrigins.length}{' '}
            件あります。出口への候補経路は {platformRoutes.length} 件です。
          </p>
          <p>
            <b>候補のうち一つを自動採用しません。</b>{' '}
            実際の列車の降車位置はGTFS-Pathwaysにないためです。
          </p>
          <p>
            候補経路の共通末尾：{sharedTail.length}
            エッジ。利用者向け名称の根拠がない区間は紙面に載せません。確認済み起点レコード：
            {dataset.reviewedAnchors.length}件。
          </p>
          <p>
            監査結果：ホーム {audit.platforms.length}
            件中、出口へ到達できないもの{' '}
            {audit.platformsWithoutExitRoute.length}件。
          </p>
        </section>
      </div>
      <ReviewerAnchorPanel key={dataset.key} dataset={dataset} graph={graph} />
      {validationRoute && (
        <section className="validation">
          <h3>検証用の接続済みノード経路（利用者向けではありません）</h3>
          <p>
            {validationRoute.nodes[0].id} →{' '}
            {diagnosticExit?.name ?? diagnosticExit?.id}：
            {validationRoute.distanceMeters.toFixed(1)}
            m。Dijkstraは実エッジだけで実行しています。
          </p>
          <ol>
            {compactIndoorRouteSteps(validationRoute).map((step, index) => (
              <li key={`${step.evidence.edgeIds[0]}-${index}`}>
                {formatIndoorStep(step)}{' '}
                <small>根拠: {step.evidence.edgeIds.join(', ')}</small>
              </li>
            ))}
          </ol>
        </section>
      )}
    </section>
  );
}

const searchReasonText: Record<
  Exclude<
    ReturnType<typeof staticGtfsRailJourneyRepository.findDirectJourney>,
    { ok: true }
  >['reason'],
  string
> = {
  'invalid-date': '出発日または時刻の形式を確認してください。',
  'weekend-not-supported': 'このPoCは平日ダイヤだけに対応しています。',
  'outside-feed-validity': '入力日は取り込み済みGTFSの有効期間外です。',
  'unsupported-station-pair':
    'このローカル時刻表では、指定区間の直通便を検索できません。',
  'no-scheduled-trip': '入力時刻以降の取り込み済み列車がありません。',
};

function UnavailableCoursePaper({
  course,
  reason,
  back = false,
}: {
  course: OutingCoursePreset;
  reason: string;
  back?: boolean;
}) {
  return (
    <article
      className={`paper ${back ? 'back-page' : 'front-page'} unavailable-course-paper`}
    >
      <header>
        <span>迷わないおでかけ紙　{back ? '裏' : '表'}</span>
        <span>{course.label}</span>
      </header>
      <h1>
        {back
          ? `${course.destination.name}まで歩く`
          : `${course.originStationName}から${course.arrivalStationName}へ`}
      </h1>
      <section className="course-unavailable">
        <b>このコースは未確定です</b>
        <p>{reason}</p>
        <p>
          {course.originStationName} → {course.arrivalStationName} →{' '}
          {course.destination.name}
        </p>
      </section>
    </article>
  );
}

export default function App() {
  const defaultCourse = outingCoursePresets[0];
  const debugEnabled = new URLSearchParams(window.location.search).get('debug') === '1';
  const [selectedCourseId, setSelectedCourseId] = useState(defaultCourse.id);
  const course = outingCoursePresetById.get(selectedCourseId) ?? defaultCourse;

  const arrivalDataset = useMemo(
    () =>
      allIndoorDatasets.find(
        (item) => item.station.id === course.arrivalStationId,
      ),
    [course.arrivalStationId],
  );
  const arrivalGraph = useMemo(
    () => (arrivalDataset ? buildIndoorGraph(arrivalDataset.gtfs) : null),
    [arrivalDataset],
  );
  const exitGroups = useMemo(
    () =>
      arrivalGraph
        ? getStationExitGroups(arrivalGraph, course.preferredExitId)
        : [],
    [arrivalGraph, course.preferredExitId],
  );

  const defaultExitGroup = useMemo(() => {
    return (
      exitGroups.find((g) =>
        isExitGroupMatchingPreferred(g, course.preferredExitId),
      ) ??
      exitGroups[0] ??
      null
    );
  }, [exitGroups, course.preferredExitId]);

  const [manualExitSelection, setManualExitSelection] = useState<{
    courseId: string;
    label: string;
  } | null>(null);
  const [routeProfileId, setRouteProfileId] = useState<MobilityProfileId>('balanced');
  const [isModeHelpOpen, setIsModeHelpOpen] = useState(false);
  const modeHelpRef = useRef<HTMLDivElement>(null);
  const [isCourseMenuOpen, setIsCourseMenuOpen] = useState(false);
  const courseMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isCourseMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (courseMenuRef.current && !courseMenuRef.current.contains(e.target as Node)) {
        setIsCourseMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsCourseMenuOpen(false);
    };
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isCourseMenuOpen]);

  useEffect(() => {
    if (!isModeHelpOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (modeHelpRef.current && !modeHelpRef.current.contains(e.target as Node)) {
        setIsModeHelpOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsModeHelpOpen(false);
    };
    window.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isModeHelpOpen]);

  const [query, setQuery] = useState<RailJourneyQuery>({
    originName: course.originStationName,
    destinationName: course.arrivalStationName,
    departureDate: '2026-09-21',
    departureTime: '07:00',
  });
  const previewPagesRef = useRef<HTMLDivElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setIsMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutsideClick);
    return () => window.removeEventListener('pointerdown', handleOutsideClick);
  }, [isMenuOpen]);

  const canShare =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function';

  const searchResult = useMemo(
    () => staticGtfsRailJourneyRepository.findDirectJourney(query),
    [query],
  );

  const arrivalPlatformResolution = useMemo(() => {
    if (!searchResult.ok || !arrivalDataset || course.arrivalPlatformAssignments.length === 0) {
      return null;
    }
    const resolved = resolveArrivalPlatform(
      searchResult.leg,
      arrivalDataset.station.id,
      course.arrivalPlatformAssignments,
    );
    return resolved.ok ? resolved.connection : null;
  }, [searchResult, arrivalDataset, course.arrivalPlatformAssignments]);

  const exitAccessibilityList = useMemo(() => {
    if (!arrivalGraph || !arrivalDataset || !arrivalPlatformResolution || exitGroups.length === 0) {
      return [];
    }
    const compressionContext = buildRegisteredStationMapCompressionContext(
      arrivalDataset.station.id,
      arrivalGraph,
    );
    return summarizeExitAccessibility(
      arrivalGraph,
      arrivalPlatformResolution.platformId,
      exitGroups,
      compressionContext,
      defaultExitGroup,
    );
  }, [arrivalGraph, arrivalDataset, arrivalPlatformResolution, exitGroups, defaultExitGroup]);

  const exitAccessibilityByLabel = useMemo(
    () => new Map(exitAccessibilityList.map((item) => [item.group.label, item])),
    [exitAccessibilityList],
  );

  const autoElevatorExitDecision = useMemo(() => {
    if (routeProfileId !== 'elevator-preferred' || !defaultExitGroup || exitAccessibilityList.length === 0) {
      return null;
    }
    const defaultAccess = exitAccessibilityByLabel.get(defaultExitGroup.label);
    if (defaultAccess?.elevatorOnly) {
      return { kind: 'default-is-ev' as const, group: defaultExitGroup };
    }
    const byDistance = (
      a: (typeof exitAccessibilityList)[number],
      b: (typeof exitAccessibilityList)[number],
    ) => (a.distanceFromReferenceMeters ?? 99999) - (b.distanceFromReferenceMeters ?? 99999);

    const bestEvOnly = exitAccessibilityList
      .filter((item) => item.elevatorOnly && item.group.label !== defaultExitGroup.label)
      .sort(byDistance)[0];
    if (bestEvOnly) {
      return {
        kind: 'auto-switched-ev' as const,
        group: bestEvOnly.group,
        fromLabel: defaultExitGroup.label,
        distanceMeters: bestEvOnly.distanceFromReferenceMeters,
      };
    }

    if (!defaultAccess?.stepFree) {
      const bestStepFree = exitAccessibilityList
        .filter((item) => item.stepFree && item.group.label !== defaultExitGroup.label)
        .sort(byDistance)[0];
      if (bestStepFree) {
        return {
          kind: 'auto-switched-stepfree' as const,
          group: bestStepFree.group,
          fromLabel: defaultExitGroup.label,
          distanceMeters: bestStepFree.distanceFromReferenceMeters,
        };
      }
    }

    return {
      kind: 'no-pure-ev-at-station' as const,
      group: defaultExitGroup,
      hasStairs: !defaultAccess?.stepFree,
    };
  }, [routeProfileId, defaultExitGroup, exitAccessibilityList, exitAccessibilityByLabel]);

  const manualExitGroup = useMemo(() => {
    if (manualExitSelection?.courseId !== course.id) return null;
    return exitGroups.find((g) => g.label === manualExitSelection.label) ?? null;
  }, [manualExitSelection, course.id, exitGroups]);

  const activeExitGroup = useMemo(() => {
    if (manualExitGroup) return manualExitGroup;
    if (autoElevatorExitDecision) return autoElevatorExitDecision.group;
    return defaultExitGroup;
  }, [manualExitGroup, autoElevatorExitDecision, defaultExitGroup]);

  const isDefaultExit = useMemo(() => {
    if (!activeExitGroup) return true;
    return isExitGroupMatchingPreferred(activeExitGroup, course.preferredExitId);
  }, [activeExitGroup, course.preferredExitId]);
  const itineraryGuide = useMemo(() => {
    if (course.unavailableReason)
      return { ok: false as const, reason: course.unavailableReason };
    if (!searchResult.ok)
      return {
        ok: false as const,
        reason: searchReasonText[searchResult.reason],
      };
    // Train search is independent from the later platform/exit/walking data.
    // Keep a verified train result visible in the diagnostic reason even when
    // the rest of a course is intentionally not yet generated.
    if (
      !course.walkingRoute ||
      !course.preferredExitId ||
      course.arrivalPlatformAssignments.length === 0
    ) {
      return {
        ok: false as const,
        reason: `列車 ${searchResult.leg.tripId} は ${searchResult.leg.from.stationName} ${searchResult.leg.from.departureTime}発 → ${searchResult.leg.to.stationName} ${searchResult.leg.to.arrivalTime}着（${searchResult.leg.headsign}行）として検索できました。ただし、公式ホーム・出口・徒歩routeが未登録のため、構内・徒歩案内は生成しません。`,
      };
    }
    const dataset = allIndoorDatasets.find(
      (item) => item.station.id === course.arrivalStationId,
    );
    if (!dataset)
      return {
        ok: false as const,
        reason: '到着駅のGTFS-Pathways fixtureが未取込です。',
      };
    const arrival = resolveArrivalPlatform(
      searchResult.leg,
      dataset.station.id,
      course.arrivalPlatformAssignments,
    );
    if (!arrival.ok || !course.preferredExitId)
      return {
        ok: false as const,
        reason:
          '公式の到着ホームまたは出口が未登録です。推測して案内を生成しません。',
      };
    const departure = resolveDeparturePlatform(
      searchResult.leg,
      searchResult.leg.from.stationId,
      course.departurePlatformAssignments,
    );
    const graph = arrivalGraph ?? buildIndoorGraph(dataset.gtfs);
    const compressionContext = buildRegisteredStationMapCompressionContext(
      dataset.station.id,
      graph,
    );
    const targetExitNodeIds = activeExitGroup
      ? activeExitGroup.nodeIds
      : Array.isArray(course.preferredExitId)
        ? course.preferredExitId
        : [course.preferredExitId];
    const elderlyScore = findBestElderlyRoute(
      graph,
      arrival.connection.platformId,
      targetExitNodeIds,
      compressionContext,
      MOBILITY_PROFILES[routeProfileId],
    );
    const stationGuide = elderlyScore
      ? buildGtfsStationGuideFromRoute(
          graph,
          dataset.station,
          {
            platformId: arrival.connection.platformId,
            exitNodeId: elderlyScore.exitId,
          },
          elderlyScore.route,
          compressionContext,
        )
      : buildGtfsStationGuide(
          graph,
          dataset.station,
          {
            platformId: arrival.connection.platformId,
            exitNodeId: targetExitNodeIds[0] ?? '',
          },
          'shortest',
          compressionContext,
        );
    const enrichedGuide = stationGuide.ok
      ? withVerifiedPathwayEnrichment(stationGuide.guide, graph, buildVerifiedPathwayEnrichments(graph))
      : undefined;
    const preferredExitNodeIds = Array.isArray(course.preferredExitId)
      ? course.preferredExitId
      : course.preferredExitId
        ? [course.preferredExitId]
        : undefined;
    const paperModel = enrichedGuide
      ? buildHomeToGateGuideModel({
          guide: enrichedGuide, graph,
          platformId: arrival.connection.platformId,
          exitNodeIds: targetExitNodeIds,
          preferredExitNodeIds,
          selectedRoute: elderlyScore?.route,
          metadata: stationOfficialGuidanceByStationId[dataset.station.id],
          arrivalPlatformFloor: course.arrivalPlatformFloor,
          compressionContext,
          humanizeWalkDistance: true,
          humanizeGateDirection: true,
          compressConsecutiveEquipment: true,
          profileId: routeProfileId,
        })
      : undefined;
    return stationGuide.ok
      ? {
          ok: true as const,
          guide: enrichedGuide!,
          graph,
          connection: arrival.connection,
          departurePlatform: departure.ok ? departure.assignment : undefined,
          walkingRoute: course.walkingRoute,
          elderlyScore: elderlyScore ?? undefined,
          stationGuideMetadata:
            stationOfficialGuidanceByStationId[dataset.station.id],
          paperModel: paperModel!,
          isDefaultExit,
          activeExitLabel:
            activeExitGroup?.label ?? elderlyScore?.exitId ?? '出口',
        }
      : {
          ok: false as const,
          reason: '公式GTFS-Pathwaysからホーム共通区間を解決できませんでした。',
        };
  }, [
    course,
    defaultCourse.id,
    query,
    searchResult,
    arrivalGraph,
    activeExitGroup,
    isDefaultExit,
    routeProfileId,
  ]);

  const recommendedStepFreeExit = useMemo(() => {
    if (!itineraryGuide.ok || !activeExitGroup) return null;
    const currentHasStairs = (itineraryGuide.elderlyScore?.stairs ?? 0) > 0;
    const currentHasEscalator = (itineraryGuide.elderlyScore?.escalators ?? 0) > 0;
    const needsAlternative =
      currentHasStairs ||
      (routeProfileId === 'elevator-preferred' && currentHasEscalator);
    if (!needsAlternative) return null;

    const others = exitAccessibilityList.filter(
      (item) => item.group.label !== activeExitGroup.label,
    );
    const byDistance = (a: typeof others[number], b: typeof others[number]) =>
      (a.distanceFromReferenceMeters ?? 99999) -
      (b.distanceFromReferenceMeters ?? 99999);

    const bestEvOnly = others.filter((item) => item.elevatorOnly).sort(byDistance)[0];
    if (bestEvOnly) {
      return { ...bestEvOnly, kind: 'elevator-only' as const, currentHasStairs };
    }
    if (currentHasStairs) {
      const bestStepFree = others.filter((item) => item.stepFree).sort(byDistance)[0];
      if (bestStepFree) {
        return { ...bestStepFree, kind: 'step-free' as const, currentHasStairs };
      }
    }
    return null;
  }, [itineraryGuide, activeExitGroup, routeProfileId, exitAccessibilityList]);

  const handleSaveImage = async (mode: 'front' | 'back' | 'spread') => {
    if (isExporting) return;
    try {
      setIsExporting(true);
      const container = previewPagesRef.current;
      if (!container) return;

      const visiblePapers = [
        ...container.querySelectorAll<HTMLElement>('.paper'),
      ].filter((el) => !el.closest('.pagination-measure'));

      const frontPaper =
        visiblePapers.find((el) => el.classList.contains('front-page')) ??
        visiblePapers[0];
      const backPaper =
        visiblePapers.find((el) => el.classList.contains('back-page')) ??
        visiblePapers[1];

      const exitLabel = itineraryGuide.ok
        ? itineraryGuide.activeExitLabel
        : '案内';

      if (mode === 'spread' && frontPaper && backPaper) {
        // Render front and back at exact 2x pixel ratio and stitch them cleanly side by side
        const [frontDataUrl, backDataUrl] = await Promise.all([
          toPng(frontPaper, { pixelRatio: 2, backgroundColor: '#ffffff' }),
          toPng(backPaper, { pixelRatio: 2, backgroundColor: '#ffffff' }),
        ]);

        const loadImg = (url: string) =>
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = url;
          });

        const [frontImg, backImg] = await Promise.all([
          loadImg(frontDataUrl),
          loadImg(backDataUrl),
        ]);

        const gap = 32; // Clean visual gutter between the two sheets
        const canvas = document.createElement('canvas');
        canvas.width = frontImg.width + backImg.width + gap;
        canvas.height = Math.max(frontImg.height, backImg.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(frontImg, 0, 0);
        ctx.drawImage(backImg, frontImg.width + gap, 0);

        const dataUrl = canvas.toDataURL('image/png');
        const filename = `迷わないおでかけ紙_${course.arrivalStationName}駅_${exitLabel}_見開き.png`;
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        return;
      }

      let targetElement: HTMLElement | null = null;
      let suffix = '';

      if (mode === 'front') {
        targetElement = frontPaper ?? null;
        suffix = '表面';
      } else if (mode === 'back') {
        targetElement = backPaper ?? null;
        suffix = '裏面';
      } else {
        targetElement = container;
        suffix = '見開き';
      }

      if (!targetElement) return;

      const filename = `迷わないおでかけ紙_${course.arrivalStationName}駅_${exitLabel}_${suffix}.png`;

      const dataUrl = await toPng(targetElement, {
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        filter: (domNode) => {
          if (domNode instanceof HTMLElement) {
            if (domNode.classList.contains('paper-overflow-warning'))
              return false;
            if (domNode.classList.contains('no-print')) return false;
          }
          return true;
        },
      });

      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      console.error('画像保存エラー:', err);
      alert('画像の保存に失敗しました。');
    } finally {
      setIsExporting(false);
    }
  };

  const handleShare = async () => {
    if (isExporting) return;
    try {
      setIsExporting(true);
      const container = previewPagesRef.current;
      if (!container) return;

      const visiblePapers = [
        ...container.querySelectorAll<HTMLElement>('.paper'),
      ].filter((el) => !el.closest('.pagination-measure'));

      const frontPaper =
        visiblePapers.find((el) => el.classList.contains('front-page')) ??
        visiblePapers[0];
      const backPaper =
        visiblePapers.find((el) => el.classList.contains('back-page')) ??
        visiblePapers[1];

      const exitLabel = itineraryGuide.ok
        ? itineraryGuide.activeExitLabel
        : '案内';
      const filename = `迷わないおでかけ紙_${course.arrivalStationName}駅_${exitLabel}.png`;

      let blob: Blob | null = null;
      if (frontPaper && backPaper) {
        const [frontDataUrl, backDataUrl] = await Promise.all([
          toPng(frontPaper, { pixelRatio: 2, backgroundColor: '#ffffff' }),
          toPng(backPaper, { pixelRatio: 2, backgroundColor: '#ffffff' }),
        ]);

        const loadImg = (url: string) =>
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = url;
          });

        const [frontImg, backImg] = await Promise.all([
          loadImg(frontDataUrl),
          loadImg(backDataUrl),
        ]);

        const gap = 32;
        const canvas = document.createElement('canvas');
        canvas.width = frontImg.width + backImg.width + gap;
        canvas.height = Math.max(frontImg.height, backImg.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D context unavailable');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(frontImg, 0, 0);
        ctx.drawImage(backImg, frontImg.width + gap, 0);

        blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png'),
        );
      } else {
        blob = await toBlob(container, {
          pixelRatio: 2,
          backgroundColor: '#ffffff',
          filter: (domNode) => {
            if (domNode instanceof HTMLElement) {
              if (domNode.classList.contains('paper-overflow-warning'))
                return false;
              if (domNode.classList.contains('no-print')) return false;
            }
            return true;
          },
        });
      }

      if (!blob) return;

      const file = new File([blob], filename, { type: 'image/png' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `迷わないおでかけ紙（${course.label}）`,
          text: `${course.arrivalStationName}駅 ${exitLabel}へのご案内です。`,
        });
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        console.error('共有エラー:', err);
      }
    } finally {
      setIsExporting(false);
    }
  };

  const selectCourse = (courseId: string) => {
    const next = outingCoursePresetById.get(courseId) ?? defaultCourse;
    setSelectedCourseId(next.id);
    setQuery((current) => ({
      ...current,
      originName: next.originStationName,
      destinationName: next.arrivalStationName,
    }));
  };
  const selectAdjacentCourse = (direction: -1 | 1) => {
    const currentIndex = outingCoursePresets.findIndex(
      (item) => item.id === course.id,
    );
    const nextIndex = adjacentCourseIndex(
      currentIndex,
      direction,
      outingCoursePresets.length,
    );
    if (nextIndex < 0) return;
    selectCourse(outingCoursePresets[nextIndex].id);
  };
  useEffect(() => {
    const handleCourseKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || isTextEntryTarget(event.target)) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      selectAdjacentCourse(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', handleCourseKeyDown);
    return () => window.removeEventListener('keydown', handleCourseKeyDown);
  }, [course.id]);
  currentPaginationRoute =
    itineraryGuide.ok && itineraryGuide.isDefaultExit
      ? itineraryGuide.walkingRoute
      : undefined;
  return (
    <main>
      {debugEnabled && <IndoorPoc />}
      <section className="editor no-print course-picker">
        <div className="toolbar-primary">
          <div className="toolbar-destination">
            <span id="course-select-label" className="toolbar-label">
              行き先
            </span>
            <div className="course-dropdown-wrap" ref={courseMenuRef}>
              <button
                type="button"
                className="course-dropdown-trigger"
                aria-haspopup="listbox"
                aria-expanded={isCourseMenuOpen}
                aria-labelledby="course-select-label course-dropdown-current"
                onClick={() => setIsCourseMenuOpen((prev) => !prev)}
              >
                <span
                  className={
                    jrEastCoursePresets.some((item) => item.id === course.id)
                      ? 'course-op-pill is-jr'
                      : 'course-op-pill is-oedo'
                  }
                >
                  {jrEastCoursePresets.some((item) => item.id === course.id) ? 'JR' : '都営'}
                </span>
                <span id="course-dropdown-current" className="course-dropdown-current">
                  {course.label}（{course.arrivalStationId === '4208' ? 'JR新宿' : course.arrivalStationName}駅）
                </span>
                <span className="course-dropdown-caret" aria-hidden="true">
                  {isCourseMenuOpen ? '▴' : '▾'}
                </span>
              </button>
              {isCourseMenuOpen && (
                <div
                  className="course-dropdown-menu"
                  role="listbox"
                  aria-labelledby="course-select-label"
                >
                  <div className="course-dropdown-group-label is-oedo">
                    <span className="course-op-pill is-oedo">都営</span>
                    都営地下鉄 大江戸線（{oedoCoursePresets.length}駅）
                  </div>
                  {oedoCoursePresets.map((item) => {
                    const selected = item.id === course.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={
                          selected
                            ? 'course-dropdown-item is-selected'
                            : 'course-dropdown-item'
                        }
                        onClick={() => {
                          selectCourse(item.id);
                          setIsCourseMenuOpen(false);
                        }}
                      >
                        <span className="course-dropdown-check" aria-hidden="true">
                          {selected ? '✓' : ''}
                        </span>
                        <span className="course-dropdown-item-label">{item.label}</span>
                        <span className="course-dropdown-item-station">
                          （{item.arrivalStationName}駅）
                        </span>
                      </button>
                    );
                  })}
                  <div className="course-dropdown-group-label is-jr">
                    <span className="course-op-pill is-jr">JR</span>
                    JR東日本 山手線主要駅（{jrEastCoursePresets.length}駅）
                  </div>
                  {jrEastCoursePresets.map((item) => {
                    const selected = item.id === course.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={
                          selected
                            ? 'course-dropdown-item is-selected'
                            : 'course-dropdown-item'
                        }
                        onClick={() => {
                          selectCourse(item.id);
                          setIsCourseMenuOpen(false);
                        }}
                      >
                        <span className="course-dropdown-check" aria-hidden="true">
                          {selected ? '✓' : ''}
                        </span>
                        <span className="course-dropdown-item-label">{item.label}</span>
                        <span className="course-dropdown-item-station">
                          （{item.arrivalStationId === '4208' ? 'JR新宿' : item.arrivalStationName}駅）
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="toolbar-route-mode" role="group" aria-label="構内ルートの選び方">
            <div className="route-mode-segmented">
              <button
                type="button"
                className="route-mode-btn"
                aria-pressed={routeProfileId === 'balanced'}
                onClick={() => setRouteProfileId('balanced')}
              >
                標準
              </button>
              <button
                type="button"
                className="route-mode-btn"
                aria-pressed={routeProfileId === 'elevator-preferred'}
                onClick={() => setRouteProfileId('elevator-preferred')}
              >
                🛗 EV優先
              </button>
            </div>
            <div className="route-mode-help-wrap" ref={modeHelpRef}>
              <button
                type="button"
                className="route-mode-help-btn"
                aria-label="エレベーター優先モードの説明を表示"
                aria-expanded={isModeHelpOpen}
                title="EV優先モードとは？"
                onClick={() => setIsModeHelpOpen((prev) => !prev)}
              >
                ?
              </button>
              {isModeHelpOpen && (
                <div className="route-mode-help-popover" role="dialog" aria-label="エレベーター優先モードの説明">
                  <div className="route-mode-help-header">
                    <strong>EV優先（階段・エスカレーター回避）とは？</strong>
                    <button
                      type="button"
                      className="route-mode-help-close"
                      aria-label="閉じる"
                      onClick={() => setIsModeHelpOpen(false)}
                    >
                      ✕
                    </button>
                  </div>
                  <p>
                    手押し車（シルバーカー）・車いす・ベビーカー・大きな荷物がある方や、エスカレーターの乗り降りが不安な方向けに、<b>エスカレーターも使わないエレベーターのみの経路</b>を優先します。
                  </p>
                  <p className="route-mode-help-sub">
                    ※初期表示の出口に地上行きエレベーターがない場合はEV対応出口へ自動で切り替え、手動で選んだ出口の場合はそのまま残して代替出口を提案します。
                  </p>
                </div>
              )}
            </div>
          </div>

          {itineraryGuide.ok && (
            <div className="paper-actions-bar no-print">
              <button
                type="button"
                className="paper-action-btn print-btn"
                onClick={() => window.print()}
              >
                🖨️ 印刷
              </button>
              <div
                className="paper-actions-menu-container"
                ref={menuContainerRef}
              >
                <button
                  type="button"
                  className="paper-action-menu-trigger"
                  onClick={() => setIsMenuOpen((prev) => !prev)}
                  aria-expanded={isMenuOpen}
                  disabled={isExporting}
                >
                  <span>💾 保存</span>
                  <span className="dropdown-caret">
                    {isMenuOpen ? '▴' : '▾'}
                  </span>
                </button>
                {isMenuOpen && (
                  <div className="paper-actions-dropdown" role="menu">
                    <button
                      type="button"
                      className="paper-dropdown-item"
                      onClick={() => {
                        setIsMenuOpen(false);
                        handleSaveImage('spread');
                      }}
                      disabled={isExporting}
                    >
                      🖼️ 見開き画像を保存
                    </button>
                    <button
                      type="button"
                      className="paper-dropdown-item"
                      onClick={() => {
                        setIsMenuOpen(false);
                        handleSaveImage('front');
                      }}
                      disabled={isExporting}
                    >
                      📄 表面のみ保存
                    </button>
                    <button
                      type="button"
                      className="paper-dropdown-item"
                      onClick={() => {
                        setIsMenuOpen(false);
                        handleSaveImage('back');
                      }}
                      disabled={isExporting}
                    >
                      📄 裏面のみ保存
                    </button>
                    {canShare && (
                      <button
                        type="button"
                        className="paper-dropdown-item share-item"
                        onClick={() => {
                          setIsMenuOpen(false);
                          handleShare();
                        }}
                        disabled={isExporting}
                      >
                        📱 LINE・SNSで送る
                      </button>
                    )}
                  </div>
                )}
              </div>
              {isExporting && (
                <span className="exporting-indicator">画像生成中...</span>
              )}
            </div>
          )}
        </div>

        {exitGroups.length > 0 && (
          <div className="exit-selector">
            <div className="exit-row">
              <span className="exit-selector-title">地上出口</span>
              <div
                className="exit-options"
                role="group"
                aria-label="地上出口の選択"
              >
                {exitGroups.map((group) => {
                  const isSelected = group.label === activeExitGroup?.label;
                  const access = exitAccessibilityByLabel.get(group.label);
                  return (
                    <button
                      key={group.label}
                      type="button"
                      className={
                        isSelected ? 'exit-option is-selected' : 'exit-option'
                      }
                      aria-pressed={isSelected}
                      title={
                        access?.elevatorOnly
                          ? `${group.label}（エレベーターのみで移動可能）`
                          : access?.stepFree
                            ? `${group.label}（階段なしで移動可能）`
                            : undefined
                      }
                      onClick={() =>
                        setManualExitSelection({
                          courseId: course.id,
                          label: group.label,
                        })
                      }
                    >
                      <span>{group.label}</span>
                      {access?.elevatorOnly ? (
                        <span className="exit-badge-ev" aria-label="エレベーターのみ可">
                          EV可
                        </span>
                      ) : access?.stepFree ? (
                        <span className="exit-badge-stepfree" aria-label="階段なし">
                          階段なし
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <span className="exit-selector-hint">
                {arrivalDataset?.station.operator === '東日本旅客鉄道'
                  ? '※JR東日本管轄のみ'
                  : '※都営管轄のみ'}
              </span>
            </div>
              {!manualExitGroup && autoElevatorExitDecision?.kind === 'auto-switched-ev' && (
                <div className="accessibility-suggestion is-auto-switched" role="status">
                  <span>
                    🛗 <b>{autoElevatorExitDecision.fromLabel}</b>には地上行きエレベーターがないため、エレベーターのみで出られる<b>「{autoElevatorExitDecision.group.label}」</b>
                    {autoElevatorExitDecision.distanceMeters !== undefined
                      ? `（約${autoElevatorExitDecision.distanceMeters}m）`
                      : ''}
                    に自動で切り替えて表示しています。
                  </span>
                  <button
                    type="button"
                    className="accessibility-revert-btn"
                    onClick={() =>
                      setManualExitSelection({
                        courseId: course.id,
                        label: autoElevatorExitDecision.fromLabel,
                      })
                    }
                  >
                    元の{autoElevatorExitDecision.fromLabel}を表示
                  </button>
                </div>
              )}
              {!manualExitGroup && autoElevatorExitDecision?.kind === 'auto-switched-stepfree' && (
                <div className="accessibility-suggestion is-auto-switched" role="status">
                  <span>
                    ℹ️ この駅の公開データにはエレベーター単独の地上出口がないため、階段を使わずに出られる<b>「{autoElevatorExitDecision.group.label}」</b>（エスカレーター併用）に切り替えて表示しています。
                  </span>
                  <button
                    type="button"
                    className="accessibility-revert-btn"
                    onClick={() =>
                      setManualExitSelection({
                        courseId: course.id,
                        label: autoElevatorExitDecision.fromLabel,
                      })
                    }
                  >
                    元の{autoElevatorExitDecision.fromLabel}を表示
                  </button>
                </div>
              )}
              {!manualExitGroup && autoElevatorExitDecision?.kind === 'no-pure-ev-at-station' && (
                <div className="accessibility-suggestion is-station-limit" role="status">
                  <span>
                    ℹ️ この駅の公開データには地上までのエレベーター単独経路がないため、
                    {autoElevatorExitDecision.hasStairs
                      ? '階段回数を最小限に抑えた経路を表示しています。'
                      : '階段を使わないエスカレーター併用の経路を表示しています。'}
                  </span>
                </div>
              )}
              {recommendedStepFreeExit && (
                <div className="accessibility-suggestion" role="status">
                  <span>
                    {routeProfileId === 'elevator-preferred' ? (
                      <>
                        ⚠️ 選択中の<b>{activeExitGroup?.label}</b>には地上行きエレベーターがないため、
                        {recommendedStepFreeExit.currentHasStairs ? 'エスカレーター・階段' : 'エスカレーター'}
                        を含む経路を表示しています。エレベーターのみで出られる出口：
                      </>
                    ) : (
                      <>
                        💡 現在の<b>{activeExitGroup?.label}</b>は途中に階段があります。
                        {recommendedStepFreeExit.kind === 'elevator-only'
                          ? 'エレベーターのみで出られる最寄り出口：'
                          : '階段を使わずに出られる最寄り出口：'}
                      </>
                    )}
                  </span>
                  <button
                    type="button"
                    className="accessibility-suggestion-btn"
                    onClick={() =>
                      setManualExitSelection({
                        courseId: course.id,
                        label: recommendedStepFreeExit.group.label,
                      })
                    }
                  >
                    {recommendedStepFreeExit.kind === 'elevator-only' ? '🛗 ' : ''}
                    {recommendedStepFreeExit.group.label}に切り替える
                    {recommendedStepFreeExit.distanceFromReferenceMeters !== undefined
                      ? `（約${recommendedStepFreeExit.distanceFromReferenceMeters}m）`
                      : ''}
                  </button>
                </div>
              )}
            </div>
          )}
        {debugEnabled && (
          <>
            <h1>
              {itineraryGuide.ok
                ? `${course.label}への往路を接続中`
                : `${course.label}コース`}
            </h1>
            <p>
              {itineraryGuide.ok
                ? `列車 ${itineraryGuide.connection.leg.tripId}から${course.arrivalStationName}駅の構内案内へ接続しています。`
                : itineraryGuide.reason}
            </p>
            {itineraryGuide.ok && itineraryGuide.elderlyScore && (
              <p className="network-note">
                <b>高齢者向け route scoring:</b>{' '}
                {formatElderlyRouteScore(itineraryGuide.elderlyScore)}
              </p>
            )}
          </>
        )}
      </section>
      {debugEnabled && itineraryGuide.ok && (
        <details className="no-print network-note">
          <summary>選択経路のPathway enrichment</summary>
          <pre>{JSON.stringify(itineraryGuide.paperModel.guide.steps.flatMap((step) =>
            (step.evidence?.edgeIds ?? []).map((pathwayId) => {
              const enrichment = step.evidence?.pathwayEnrichments?.find((item) => item.pathwayId === pathwayId);
              const edge = itineraryGuide.graph.edges.find((item) => item.id === pathwayId);
              return {
                step: step.instruction, pathwayId, verified: Boolean(enrichment),
                walkingLinkId: enrichment?.walkingLinkId,
                pathwayType: edge?.movementType, routeType: enrichment?.routeType,
                direction: enrichment?.walkingDirection,
                spaceId: enrichment?.spaceId, facilityId: enrichment?.facilityId,
                matchMethod: enrichment?.matchMethod,
              };
            })), null, 2)}</pre>
        </details>
      )}
      <section className="print-area">
        <div className="preview-pages" ref={previewPagesRef}>
          {itineraryGuide.ok ? (
            <IndoorStationPaper
              paperModel={itineraryGuide.paperModel}
              connection={itineraryGuide.connection}
              departurePlatform={itineraryGuide.departurePlatform}
              backContent={
                <AlternateExitPaper
                  stationName={course.arrivalStationName}
                  exitLabel={itineraryGuide.activeExitLabel}
                  destinationName={course.destination.name}
                  exitCoordinates={
                    activeExitGroup?.lat !== undefined &&
                    activeExitGroup?.lon !== undefined
                      ? {
                          lat: activeExitGroup.lat,
                          lon: activeExitGroup.lon,
                        }
                      : undefined
                  }
                />
              }
            />
          ) : (
            <>
              <PaperPreviewFrame label="A4表面">
                <UnavailableCoursePaper
                  course={course}
                  reason={itineraryGuide.reason ?? '必要な情報が未登録です。'}
                />
              </PaperPreviewFrame>
              <PaperPreviewFrame label="A4裏面">
                <UnavailableCoursePaper
                  course={course}
                  reason={itineraryGuide.reason ?? '必要な情報が未登録です。'}
                  back
                />
              </PaperPreviewFrame>
            </>
          )}
        </div>
      </section>
      <footer className="app-disclaimer-footer no-print">
        <div className="app-disclaimer-inner">
          <p className="app-disclaimer-Alert">
            <strong>ご利用上の注意・免責事項：</strong>
            本アプリケーションが利用する公共交通データは、公共交通オープンデータセンターにおいて提供されるものです。公共交通事業者により提供されたデータを元にしていますが、必ずしも正確・完全なものとは限りません（エレベーター等の設備点検・工事情報やリアルタイム運行状況は反映されません）。
            <strong>本アプリケーションの表示内容や操作について、公共交通事業者への直接の問合せは行わないでください。</strong>
          </p>
          <p className="app-disclaimer-meta">
            <span>
              データ出典：東京都交通局・東日本旅客鉄道・公共交通オープンデータ協議会（GTFS / GTFS-Pathways, CC BY 4.0）／国土交通省 ほこナビDP（PDL 1.0）／© OpenStreetMap contributors
            </span>
            <a
              href={DEVELOPER_CONTACT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="app-disclaimer-contact"
            >
              本アプリに関するお問い合わせ（開発者連絡先）
            </a>
          </p>
        </div>
      </footer>
    </main>
  );
}
