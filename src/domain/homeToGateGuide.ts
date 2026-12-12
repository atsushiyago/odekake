import type { StationOfficialGuidance } from '../data/stationOfficialGuidance'
import { stationCarNumberingByStationId, type PlatformCarNumbering } from '../data/stationCarNumbering'
import { findPlatformGateLevelConsensus, platformOriginNodes, type IndoorGraph, type IndoorRoute, type IndoorRouteCompressionContext } from './indoorRouting'
import { presentOfficialHomeGuidance } from './officialGuidancePresentation'
import { fareGateIdentity } from './routeOrder'
import { findSafeGateRejoin } from './safeRejoin'
import { withFareGateExitDirections, withStationGuidePresentation, withWalkDistanceInstructions } from './stationGuidePresentation'
import type { GuideStep, StationGuide } from './types'
import { withVerifiedVerticalMovementInstructions } from './verticalMovementPresentation'
import type { MobilityProfileId } from './elderlyRouteScoring'

function stepBearingDegrees(step: GuideStep, graph: IndoorGraph): number | undefined {
  const fromId = step.evidence?.fromNodeId
  const toId = step.evidence?.toNodeId
  if (!fromId || !toId) return undefined
  const from = graph.nodes.get(fromId)
  const to = graph.nodes.get(toId)
  if (!from || !to) return undefined
  const dx = (to.longitude - from.longitude) * Math.cos((from.latitude * Math.PI) / 180)
  const dy = to.latitude - from.latitude
  if (Math.hypot(dx, dy) < 1e-7) return undefined
  return (Math.atan2(dy, dx) * 180) / Math.PI
}

function isSameAxisBearing(degA: number | undefined, degB: number | undefined, maxAxisDiff = 35): boolean {
  if (degA === undefined || degB === undefined) return true
  const rawDiff = Math.abs(degA - degB) % 360
  const acuteDiff = rawDiff > 180 ? 360 - rawDiff : rawDiff
  const axisDiff = Math.min(acuteDiff, Math.abs(180 - acuteDiff))
  return axisDiff <= maxAxisDiff
}

function formatCompressedFloorDestination(label: string | undefined): string | undefined {
  if (!label) return undefined
  const value = label.trim()
  if (/^地下\d+階$/.test(value) || /^地下中\d+階$/.test(value) || /^地上\d+階$/.test(value)) {
    return value === '地上1階' ? '地上' : value
  }
  if (/^地上階?$/.test(value) || /^(?:ground|g|1f)$/i.test(value)) return '地上'
  const basement = value.match(/^B(\d+)F$/i)
  if (basement) return `地下${basement[1]}階`
  return undefined
}

export function estimatePlatformCarPositionLabel(
  graph: IndoorGraph,
  platformId: string,
  originId: string | undefined,
  carNumbering: PlatformCarNumbering | undefined = stationCarNumberingByStationId[graph.stationId],
): string | undefined {
  if (!originId || !carNumbering || carNumbering.totalCars < 1) return undefined
  const origins = platformOriginNodes(graph, platformId)
  if (origins.length < 2) return undefined
  const originNode = graph.nodes.get(originId)
  if (!originNode) return undefined

  const lats = origins.map(o => o.latitude)
  const lons = origins.map(o => o.longitude)
  const dLat = Math.max(...lats) - Math.min(...lats)
  const dLon = (Math.max(...lons) - Math.min(...lons)) * Math.cos((lats[0] * Math.PI) / 180)
  const sorted = [...origins].sort((a, b) =>
    dLat >= dLon ? a.latitude - b.latitude : a.longitude - b.longitude,
  )
  const first = sorted[0]
  const last = sorted.at(-1)!
  const totalSpan = Math.hypot(
    last.latitude - first.latitude,
    (last.longitude - first.longitude) * Math.cos((first.latitude * Math.PI) / 180),
  )
  if (totalSpan < 1e-5) return undefined

  const distFromFirst = Math.hypot(
    originNode.latitude - first.latitude,
    (originNode.longitude - first.longitude) * Math.cos((first.latitude * Math.PI) / 180),
  )
  const t = Math.max(0, Math.min(1, distFromFirst / totalSpan))

  const maxCars = carNumbering.totalCars
  const carNumber = carNumbering.direction === 'descending'
    ? Math.round(maxCars - t * (maxCars - 1))
    : Math.round(1 + t * (maxCars - 1))
  const clamped = Math.max(1, Math.min(maxCars, carNumber))
  return `${clamped}号車付近`
}

function formatVerticalActionInstruction(
  facilityType: 'escalator' | 'elevator' | 'stairs',
  verb: '上がる' | '下りる' | '進む',
  destFloor: string | undefined,
   mentionsGround: boolean,
): string {
  const equipName =
    facilityType === 'escalator'
      ? 'エスカレーター'
      : facilityType === 'elevator'
      ? 'エレベーター'
      : '階段'
  const effectiveFloor = destFloor ?? (mentionsGround && verb === '上がる' ? '地上' : undefined)
  if (effectiveFloor && (verb === '上がる' || verb === '下りる')) {
    return `${equipName}で${effectiveFloor}へ${verb}`
  }
  if (facilityType === 'stairs') {
    return verb === '上がる' || verb === '下りる' ? `階段を${verb}` : '階段を使う'
  }
  if (facilityType === 'escalator') {
    return verb === '上がる' || verb === '下りる' ? `エスカレーターで${verb}` : 'エスカレーターを使う'
  }
  return verb === '上がる' || verb === '下りる' ? `エレベーターで${verb}` : 'エレベーターで移動する'
}

function refineSingleVerticalStepInstruction(
  step: GuideStep,
  officialFloorsByLevelIndex: Readonly<Record<number, { label: string; sourceUrl: string }>>,
): GuideStep {
  if (
    step.facility !== 'stairs' &&
    step.facility !== 'escalator' &&
    step.facility !== 'elevator'
  ) {
    return step
  }
  if (!step.instruction.includes('使う') && !step.instruction.includes('移動する')) {
    return step
  }
  const fromLevel = step.evidence?.fromLevelIndex
  const toLevel = step.evidence?.toLevelIndex
  if (fromLevel === undefined || toLevel === undefined || fromLevel === toLevel) {
    return step
  }
  const verb = toLevel > fromLevel ? '上がる' : '下りる'
  const rawFloorLabel =
    officialFloorsByLevelIndex[toLevel]?.label ??
    (toLevel === 0 && fromLevel < 0 ? '地上' : undefined)
  const destFloor = formatCompressedFloorDestination(rawFloorLabel)
  const instruction = formatVerticalActionInstruction(step.facility, verb, destFloor, false)
  return instruction === step.instruction ? step : { ...step, instruction }
}

function compressConsecutiveEquipmentSteps(
  steps: GuideStep[],
  graph: IndoorGraph,
  officialFloorsByLevelIndex: Readonly<Record<number, { label: string; sourceUrl: string }>> = {},
): GuideStep[] {
  const result: GuideStep[] = []
  let i = 0

  while (i < steps.length) {
    const current = steps[i]

    if (
      current.facility === 'escalator' ||
      current.facility === 'stairs' ||
      current.facility === 'elevator'
    ) {
      const facilityType = current.facility
      const baseBearing = stepBearingDegrees(current, graph)
      let j = i + 1
      const mergedVerticalSteps: GuideStep[] = [current]

      while (j < steps.length) {
        const next = steps[j]
        const prevVertical = mergedVerticalSteps.at(-1)!
        const hasOpposingLevels = (a: GuideStep, b: GuideStep) => {
          const aDir =
            a.evidence?.fromLevelIndex !== undefined &&
            a.evidence?.toLevelIndex !== undefined &&
            a.evidence.toLevelIndex !== a.evidence.fromLevelIndex
              ? Math.sign(a.evidence.toLevelIndex - a.evidence.fromLevelIndex)
              : 0
          const bDir =
            b.evidence?.fromLevelIndex !== undefined &&
            b.evidence?.toLevelIndex !== undefined &&
            b.evidence.toLevelIndex !== b.evidence.fromLevelIndex
              ? Math.sign(b.evidence.toLevelIndex - b.evidence.fromLevelIndex)
              : 0
          return aDir !== 0 && bDir !== 0 && aDir !== bDir
        }

        if (
          next.facility === facilityType &&
          !hasOpposingLevels(prevVertical, next) &&
          isSameAxisBearing(baseBearing, stepBearingDegrees(next, graph), 50)
        ) {
          mergedVerticalSteps.push(next)
          j++
        } else if (
          next.facility === undefined &&
          next.instruction.startsWith('通路') &&
          j + 1 < steps.length &&
          steps[j + 1].facility === facilityType &&
          !hasOpposingLevels(prevVertical, steps[j + 1])
        ) {
          const rawDist = next.evidence?.distanceMeters
          const distMatch = next.instruction.match(/約(\d+)m/)
          const dist = rawDist ?? (distMatch ? parseInt(distMatch[1], 10) : 0)
          const nextVertical = steps[j + 1]
          // Short landings (<= 6m) inside a stairwell/escalator bank may turn 90 degrees;
          // slightly longer connectors (<= 16m) require general directional continuity.
          if (
            dist <= 6 ||
            (dist <= 16 && isSameAxisBearing(baseBearing, stepBearingDegrees(nextVertical, graph), 60))
          ) {
            mergedVerticalSteps.push(nextVertical)
            j += 2
          } else {
            break
          }
        } else {
          break
        }
      }

      if (mergedVerticalSteps.length >= 2 && j > i + 1) {
        const lastVerticalStep = mergedVerticalSteps.at(-1)!
        const toLevel = lastVerticalStep.evidence?.toLevelIndex
        const fromLevel = current.evidence?.fromLevelIndex
        const anyUp = mergedVerticalSteps.some(s => s.instruction.includes('上がる') || s.instruction.includes('上の階'))
        const anyDown = mergedVerticalSteps.some(s => s.instruction.includes('下りる') || s.instruction.includes('下の階'))
        const isUp =
          (toLevel !== undefined && fromLevel !== undefined && toLevel > fromLevel) ||
          (anyUp && !anyDown)
        const isDown =
          (toLevel !== undefined && fromLevel !== undefined && toLevel < fromLevel) ||
          (anyDown && !anyUp)
        const verb: '上がる' | '下りる' | '進む' = isUp ? '上がる' : isDown ? '下りる' : '進む'

        const rawFloorLabel =
          toLevel !== undefined
            ? officialFloorsByLevelIndex[toLevel]?.label ??
              (toLevel === 0 && (fromLevel === undefined || fromLevel < 0) ? '地上' : undefined)
            : undefined
        const destFloor = formatCompressedFloorDestination(rawFloorLabel)
        const mentionsGround = mergedVerticalSteps.some(s => s.instruction.includes('地上へ'))
        const mergedInstruction = formatVerticalActionInstruction(
          facilityType,
          verb,
          destFloor,
          mentionsGround,
        )

        result.push({
          ...lastVerticalStep,
          id: `compressed-${current.id}-${lastVerticalStep.id}`,
          instruction: mergedInstruction,
          evidence: lastVerticalStep.evidence
            ? {
                ...lastVerticalStep.evidence,
                fromNodeId: current.evidence?.fromNodeId ?? lastVerticalStep.evidence.fromNodeId,
                fromLevelIndex: fromLevel,
                toLevelIndex: toLevel,
                edgeIds: mergedVerticalSteps.flatMap(s => s.evidence?.edgeIds ?? []),
                routeOrder: mergedVerticalSteps.flatMap(s => s.evidence?.routeOrder ?? []),
                pathwayEnrichments: mergedVerticalSteps.flatMap(s => s.evidence?.pathwayEnrichments ?? []),
              }
            : undefined,
        })
        i = j
        continue
      }
    }

    result.push(refineSingleVerticalStepInstruction(current, officialFloorsByLevelIndex))
    i++
  }

  return result.filter((step, idx) => {
    if (step.facility !== undefined || !step.instruction.startsWith('通路')) return true
    const rawDist = step.evidence?.distanceMeters
    const distMatch = step.instruction.match(/約(\d+)m/)
    const dist = rawDist ?? (distMatch ? parseInt(distMatch[1], 10) : 0)
    if (dist > 10) return true
    const next = result[idx + 1]
    if (
      idx === 0 &&
      next &&
      (next.facility === 'escalator' ||
        next.facility === 'elevator' ||
        next.facility === 'stairs')
    ) {
      return false
    }
    if (
      next &&
      (next.facility === 'gate' ||
        next.facility === 'exit' ||
        next.instruction.includes('へ出る'))
    ) {
      return false
    }
    return true
  })
}

/** Domain-owned paper composition. The UI never chooses a semantic boundary,
 * removes GTFS actions or decides whether an official route can be spliced in.
 */
export function buildHomeToGateGuideModel(input: {
  guide: StationGuide
  graph: IndoorGraph
  platformId: string
  exitNodeIds: string[]
  preferredExitNodeIds?: string[]
  selectedRoute?: IndoorRoute
  metadata?: StationOfficialGuidance
  carNumbering?: PlatformCarNumbering
  arrivalPlatformFloor?: { label: string; levelIndex: number }
  humanizeWalkDistance?: boolean
  humanizeGateDirection?: boolean
  compressConsecutiveEquipment?: boolean
  profileId?: MobilityProfileId
  compressionContext?: IndoorRouteCompressionContext
}) {
  const { graph, platformId, metadata } = input
  const consensus = findPlatformGateLevelConsensus(graph, platformId, input.exitNodeIds)
  const safeRejoin = findSafeGateRejoin(graph, platformId, input.exitNodeIds, input.selectedRoute)
  const directed = withFareGateExitDirections(input.guide, graph, { enabled: input.humanizeGateDirection })
  const walked = withWalkDistanceInstructions(directed, { enabled: input.humanizeWalkDistance })
  const presentation = withVerifiedVerticalMovementInstructions(walked, graph, input.compressionContext?.officialFloorsByLevelIndex)
  const official = presentOfficialHomeGuidance(
    metadata && (!metadata.requiresLevelConsensus || consensus) ? metadata.officialGuidance : [],
    consensus?.direction,
  )
  const officialPlatformEquipment = metadata?.officialGuidance.find(item => item.scope === 'platform-to-gate')?.equipment
  const conflictsWithElevatorPreference =
    input.profileId === 'elevator-preferred' &&
    officialPlatformEquipment !== undefined &&
    officialPlatformEquipment !== 'elevator'
  const gateIndex = presentation.steps.findIndex(step => step.facility === 'gate')
  const gate = presentation.steps[gateIndex]
  const gateIdentity = gate?.evidence
    ? fareGateIdentity({
        movementType: 'fare-gate',
        fromNodeId: gate.evidence.fromNodeId ?? '',
        toNodeId: gate.evidence.toNodeId ?? '',
      })
    : undefined

  const isPreferredExit =
    !input.preferredExitNodeIds ||
    input.preferredExitNodeIds.length === 0 ||
    input.exitNodeIds.some(id => input.preferredExitNodeIds!.includes(id))

  const preferredGateRejoin =
    !isPreferredExit && input.preferredExitNodeIds
      ? findSafeGateRejoin(graph, platformId, input.preferredExitNodeIds)
      : undefined

  const sameGateAsPreferredExit =
    isPreferredExit ||
    Boolean(preferredGateRejoin?.ok && gateIdentity === preferredGateRejoin.identity)

  // A selected guide or merged guide must contain this same boundary. A union
  // of alternative gate IDs or a matching level is not sufficient evidence.
  const guideReachesRejoin = sameGateAsPreferredExit && safeRejoin.ok && gate?.evidence && gateIdentity === safeRejoin.identity && (gate.evidence.routeOrder ?? []).length > 0
    && gate.evidence.routeOrder!.every(source => source.semanticType === 'fare-gate'
      && source.traversals.length === 1
      && source.traversals[0].fromNodeId === safeRejoin.fromNodeId
      && source.traversals[0].toNodeId === safeRejoin.toNodeId)
  const preGateSteps = presentation.steps.slice(0, gateIndex < 0 ? presentation.steps.length : gateIndex)
  const preGateVerticalSteps = preGateSteps.filter(
    step => step.facility === 'stairs' || step.facility === 'elevator' || step.facility === 'escalator',
  )
  const preGateVerticalCount = preGateVerticalSteps.length
  const preGateVerticalTypes = new Set(preGateVerticalSteps.map(step => step.facility))
  const hasHomeVertical = preGateVerticalCount > 0
  // A single-line official summary ("take X to the gate floor") is only safe when
  // the platform-to-gate journey does not require switching between different
  // vertical equipment types (e.g. escalator → elevator) at an intermediate floor.
  const wantsRejoin =
    metadata?.preGatePresentation === 'safe-rejoin' &&
    preGateVerticalTypes.size <= 1 &&
    !conflictsWithElevatorPreference
  const genericInstruction = consensus ? `ホームから改札階へ${consensus.direction === 'up' ? '上がる' : '下りる'}` : undefined
  const instruction = official.homeInstruction ?? genericInstruction
  // Without proof, leave every GTFS action in place and do not prepend an
  // unrelated official equipment route. Retain-details also must not duplicate
  // a vertical action already represented by the selected GTFS route.
  const useHomeInstruction = Boolean(guideReachesRejoin && instruction && (wantsRejoin || !hasHomeVertical))
  const hiddenHomeDetails = Boolean(wantsRejoin && useHomeInstruction)
  const detailSteps = hiddenHomeDetails ? presentation.steps.slice(gateIndex) : presentation.steps
  const homeStep: GuideStep | undefined = useHomeInstruction && safeRejoin.ok ? {
    id: 'paper-home-vertical', instruction: instruction!,
    evidence: {
      source: official.sourceUrl ? 'manual-review' : 'gtfs-pathways',
      sourceUrl: official.sourceUrl ?? graph.source.url,
      homeGuidance: {
        scope: 'platform-to-gate',
        sourceUrls: [...new Set(metadata?.officialGuidance.filter(item => item.scope === 'platform-to-gate').map(item => item.source.url) ?? [])],
        levelConsensus: consensus ?? undefined,
        rejoinSources: safeRejoin.sources,
      },
    },
  } : undefined

  // For alternate routes that pass through a different gate (!sameGateAsPreferredExit or !safeRejoin.ok)
  // and have multiple pre-gate vertical segments (e.g. Shinjuku exit 4, Roppongi exit 5/6),
  // apply axis-aware and floor-aware compression across the route.
  let effectiveSteps: GuideStep[]
  if (homeStep) {
    if (input.compressConsecutiveEquipment && detailSteps.length > 1) {
      const gateStep = detailSteps[0]
      const compressedPostGate = compressConsecutiveEquipmentSteps(
        detailSteps.slice(1),
        graph,
        input.compressionContext?.officialFloorsByLevelIndex,
      )
      effectiveSteps = [homeStep, gateStep, ...compressedPostGate]
    } else {
      effectiveSteps = [homeStep, ...detailSteps]
    }
  } else if (
    input.compressConsecutiveEquipment ||
    ((!safeRejoin.ok || !sameGateAsPreferredExit || !metadata) && gateIndex > 0)
  ) {
    if (input.compressConsecutiveEquipment || preGateVerticalCount >= 2 || !sameGateAsPreferredExit || !metadata) {
      effectiveSteps = compressConsecutiveEquipmentSteps(
        detailSteps,
        graph,
        input.compressionContext?.officialFloorsByLevelIndex,
      )
    } else {
      effectiveSteps = detailSteps
    }
  } else if (
    preGateVerticalCount >= 2 &&
    detailSteps[0]?.facility === undefined &&
    detailSteps[0]?.instruction.startsWith('通路') &&
    (detailSteps[1]?.facility === 'escalator' ||
      detailSteps[1]?.facility === 'elevator' ||
      detailSteps[1]?.facility === 'stairs') &&
    (detailSteps[0]?.evidence?.distanceMeters ?? Infinity) <= 10
  ) {
    effectiveSteps = detailSteps.slice(1)
  } else {
    effectiveSteps = detailSteps
  }

  // When the destination exit node itself is a ticket gate (e.g. JR "北改札", "東南改札")
  // and there are no movement steps after passing that gate, consolidate the redundant
  // "改札を通る -> ○○改札へ出る" pair into a single clear gate-exit instruction.
  if (
    input.compressConsecutiveEquipment &&
    presentation.exit.trim().endsWith('改札') &&
    effectiveSteps.length >= 2 &&
    effectiveSteps.at(-1)?.facility === 'exit' &&
    effectiveSteps.at(-2)?.facility === 'gate'
  ) {
    const gateStep = effectiveSteps.at(-2)!
    const floorPrefix = gateStep.evidence?.officialFloor
      ? `${gateStep.evidence.officialFloor.label}の`
      : ''
    effectiveSteps = [
      ...effectiveSteps.slice(0, -2),
      {
        ...gateStep,
        instruction: `${floorPrefix}${presentation.exit.trim()}を出る`,
      },
    ]
  }

  const shouldUseDynamicCarPosition =
    Boolean(input.selectedRoute) &&
    (!isPreferredExit || !official.carPositionLabel) &&
    !useHomeInstruction

  const dynamicCarLabel = shouldUseDynamicCarPosition
    ? estimatePlatformCarPositionLabel(
        graph,
        platformId,
        input.selectedRoute?.nodes[0]?.id,
        input.carNumbering,
      )
    : undefined

  const carPositionLabel = dynamicCarLabel ?? official.carPositionLabel
  const carPositionHint = dynamicCarLabel
    ? `できれば${dynamicCarLabel}に乗る`
    : official.carPositionHint

  const guide = withStationGuidePresentation({ ...presentation, steps: effectiveSteps })
  let number = 0
  const sections = (guide.sections ?? []).map(section => ({ ...section, steps: section.steps.map(step => ({ step, number: ++number })) }))
  const floor = input.arrivalPlatformFloor
  const arrivalFloorLabel = floor && [...graph.nodes.values()].some(node => node.parentPlatformId === platformId && node.levelIndex === floor.levelIndex) ? floor.label : undefined
  return {
    guide,
    sections,
    carPositionLabel,
    carPositionHint,
    arrivalFloorLabel,
    safeRejoin,
    hiddenHomeDetails,
  }
}

export type HomeToGateGuideModel = ReturnType<typeof buildHomeToGateGuideModel>
