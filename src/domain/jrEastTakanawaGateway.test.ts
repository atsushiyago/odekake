import { describe, expect, it } from 'vitest'
import takanawaExtraction from '../data/fixtures/jr2026-takanawa-gateway-gtfs-pathways.json'
import shibuyaExtraction from '../data/fixtures/jr2026-shibuya-gtfs-pathways.json'
import ikebukuroExtraction from '../data/fixtures/jr2026-ikebukuro-gtfs-pathways.json'
import shinagawaExtraction from '../data/fixtures/jr2026-shinagawa-gtfs-pathways.json'
import shinjukuExtraction from '../data/fixtures/jr2026-shinjuku-gtfs-pathways.json'
import tokyoExtraction from '../data/fixtures/jr2026-tokyo-gtfs-pathways.json'
import { extractGtfsPathwaysStation, type GtfsPathwaysFeed } from '../data/adapters/gtfsPathwaysAdapter'
import { buildGtfsStationGuideFromRoute, buildIndoorGraph } from './indoorRouting'
import { findBestElderlyRoute, MOBILITY_PROFILES } from './elderlyRouteScoring'
import { withStationGuidePresentation, withWalkDistanceInstructions } from './stationGuidePresentation'
import { staticGtfsRailJourneyRepository } from '../data/repositories/staticGtfsRailJourneyRepository'
import { allCoursePresets, outingCoursePresetById } from '../data/coursePresets'
import { allIndoorDatasets } from '../data/catalogs/oedo2026IndoorDatasets'
import { estimatePlatformCarPositionLabel, buildHomeToGateGuideModel } from './homeToGateGuide'
import { getStationExitGroups } from './stationExitOptions'
import type { StationRef } from './types'

describe('JR East Takanawa Gateway Station', () => {
  const station: StationRef = {
    id: '4229',
    name: '高輪ゲートウェイ',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    takanawaExtraction as GtfsPathwaysFeed,
    { id: '4229', name: '高輪ゲートウェイ' }
  )

  it('successfully extracts raw GTFS-Pathways data for Takanawa Gateway', () => {
    expect(rawData.stationId).toBe('4229')
    expect(rawData.stationName).toBe('高輪ゲートウェイ')
    expect(rawData.stops.length).toBeGreaterThan(100)
    expect(rawData.pathways.length).toBeGreaterThan(150)
  })

  it('scores elderly route and builds full guide from Platform 1 to South Gate', () => {
    const graph = buildIndoorGraph(rawData)
    const elderlyRoute = findBestElderlyRoute(graph, '4229P1', ['4229N0640'])

    expect(elderlyRoute).not.toBeNull()
    if (!elderlyRoute) return

    const result = buildGtfsStationGuideFromRoute(
      graph,
      station,
      { platformId: '4229P1', exitNodeId: elderlyRoute.exitId },
      elderlyRoute.route
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return

    const presented = withWalkDistanceInstructions(
      withStationGuidePresentation(result.guide),
      { enabled: true }
    )

    expect(presented.steps.length).toBeGreaterThan(0)
    expect(presented.steps.some(step => step.instruction.includes('改札'))).toBe(true)
    expect(presented.steps.at(-1)?.instruction).toBe('南改札へ出る')
  })

  it('scores elderly route and builds full guide from Platform 1 to North Gate', () => {
    const graph = buildIndoorGraph(rawData)
    const elderlyRoute = findBestElderlyRoute(graph, '4229P1', ['4229N0756'])

    expect(elderlyRoute).not.toBeNull()
    if (!elderlyRoute) return

    const result = buildGtfsStationGuideFromRoute(
      graph,
      station,
      { platformId: '4229P1', exitNodeId: elderlyRoute.exitId },
      elderlyRoute.route
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return

    const presented = withWalkDistanceInstructions(
      withStationGuidePresentation(result.guide),
      { enabled: true }
    )

    expect(presented.steps.length).toBeGreaterThan(0)
    expect(presented.steps.some(step => step.instruction.includes('改札'))).toBe(true)
    expect(presented.steps.at(-1)?.instruction).toBe('北改札へ出る')
  })

  it('finds direct Yamanote Line scheduled journey from Shinagawa to Takanawa Gateway', () => {
    const result = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '品川',
      destinationName: '高輪ゲートウェイ',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.leg.tripId).toBe('4210622G')
    expect(result.leg.from.departureTime).toBe('07:02')
    expect(result.leg.to.arrivalTime).toBe('07:04')
    expect(result.leg.routeName).toBe('山手線')
  })

  it('registers the Sengakuji course preset and matches dataset', () => {
    const sengakujiCourse = allCoursePresets.find(c => c.id === 'shinagawa-takanawa-gateway-sengakuji')
    expect(sengakujiCourse).toBeDefined()
    expect(sengakujiCourse?.label).toBe('泉岳寺')
    expect(sengakujiCourse?.arrivalStationId).toBe('4229')

    const dataset = allIndoorDatasets.find(d => d.station.id === sengakujiCourse?.arrivalStationId)
    expect(dataset).toBeDefined()
    expect(dataset?.station.name).toBe('高輪ゲートウェイ')
    expect(dataset?.station.operator).toBe('東日本旅客鉄道')

    expect(outingCoursePresetById.get('shinagawa-takanawa-gateway-sengakuji')).toBeDefined()
  })

  it('estimates platform car position on 11-car scale for Takanawa Gateway', () => {
    const graph = buildIndoorGraph(rawData)
    const carPos = estimatePlatformCarPositionLabel(graph, '4229P1', '4229N0623')
    expect(carPos).toBeDefined()
    expect(carPos).toMatch(/\d+号車付近/)
  })

  it('extracts exit groups with South and North ticket gates', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    const exitNames = groups.map(g => g.rawName)
    expect(exitNames).toContain('南改札')
    expect(exitNames).toContain('北改札')
  })

  it('produces consistent vertical movement instructions for both North Gate and South Gate in paper model', () => {
    const graph = buildIndoorGraph(rawData)
    for (const exitId of ['4229N0756', '4229N0640']) {
      const elderlyScore = findBestElderlyRoute(graph, '4229P1', [exitId])
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4229P1', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4229P1',
        exitNodeIds: [exitId],
        preferredExitNodeIds: ['4229N0756'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '1階', levelIndex: 1 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.some(s => s.facility === 'elevator' || s.facility === 'escalator' || s.facility === 'stairs')).toBe(true)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })
})

describe('JR East Shibuya Station', () => {
  const station: StationRef = {
    id: '4205',
    name: '渋谷',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    shibuyaExtraction as GtfsPathwaysFeed,
    { id: '4205', name: '渋谷' }
  )

  it('extracts exit groups and builds paper guide model for every exit of Shibuya', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    expect(groups.length).toBeGreaterThanOrEqual(5)

    for (const group of groups) {
      const elderlyScore = findBestElderlyRoute(graph, '4205P2', group.nodeIds)
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4205P2', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4205P2',
        exitNodeIds: group.nodeIds,
        preferredExitNodeIds: ['4205N1534'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '2階', levelIndex: 2 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.length).toBeGreaterThan(0)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })

  it('finds direct Yamanote Line scheduled journey from Shinjuku to Shibuya and registers preset', () => {
    const result = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '新宿',
      destinationName: '渋谷',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.leg.tripId).toBe('4210668G')
    expect(result.leg.from.departureTime).toBe('07:01')
    expect(result.leg.to.arrivalTime).toBe('07:08')
    expect(result.leg.routeName).toBe('山手線')

    const hachikoCourse = outingCoursePresetById.get('shinjuku-shibuya-hachiko')
    expect(hachikoCourse).toBeDefined()
    expect(hachikoCourse?.label).toBe('ハチ公前広場')
    expect(hachikoCourse?.arrivalStationId).toBe('4205')
  })
})

describe('JR East Ikebukuro Station', () => {
  const station: StationRef = {
    id: '4212',
    name: '池袋',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    ikebukuroExtraction as GtfsPathwaysFeed,
    { id: '4212', name: '池袋' }
  )

  it('extracts exit groups and builds paper guide model for every exit of Ikebukuro', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    expect(groups.length).toBe(6)

    for (const group of groups) {
      const elderlyScore = findBestElderlyRoute(graph, '4212P7', group.nodeIds)
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4212P7', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4212P7',
        exitNodeIds: group.nodeIds,
        preferredExitNodeIds: ['4212N0956'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '1階', levelIndex: 1 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.length).toBeGreaterThan(0)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })

  it('finds direct Yamanote Line scheduled journey from Shinjuku to Ikebukuro and registers preset', () => {
    const result = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '新宿',
      destinationName: '池袋',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.leg.tripId).toBe('4200601G')
    expect(result.leg.from.departureTime).toBe('07:13')
    expect(result.leg.to.arrivalTime).toBe('07:22')
    expect(result.leg.routeName).toBe('山手線')

    const geigekiCourse = outingCoursePresetById.get('shinjuku-ikebukuro-geigeki')
    expect(geigekiCourse).toBeDefined()
    expect(geigekiCourse?.label).toBe('東京芸術劇場')
    expect(geigekiCourse?.arrivalStationId).toBe('4212')
  })
})

describe('JR East Shinagawa Station', () => {
  const station: StationRef = {
    id: '4230',
    name: '品川',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    shinagawaExtraction as GtfsPathwaysFeed,
    { id: '4230', name: '品川' }
  )

  it('extracts exit groups (excluding Shinkansen transfer gates) and builds paper guide model for every exit of Shinagawa', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    expect(groups.length).toBe(4)

    for (const group of groups) {
      const elderlyScore = findBestElderlyRoute(graph, '4230P3', group.nodeIds)
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4230P3', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4230P3',
        exitNodeIds: group.nodeIds,
        preferredExitNodeIds: ['4230N0005'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '1階', levelIndex: 1 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.length).toBeGreaterThan(0)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })

  it('finds direct Yamanote Line scheduled journey from Tokyo to Shinagawa and registers preset', () => {
    const result = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '東京',
      destinationName: '品川',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.leg.tripId).toBe('4200605G')
    expect(result.leg.from.departureTime).toBe('07:13')
    expect(result.leg.to.arrivalTime).toBe('07:26')
    expect(result.leg.routeName).toBe('山手線')

    const aquaParkCourse = outingCoursePresetById.get('tokyo-shinagawa-aqua-park')
    expect(aquaParkCourse).toBeDefined()
    expect(aquaParkCourse?.label).toBe('アクアパーク品川')
    expect(aquaParkCourse?.arrivalStationId).toBe('4230')
  })
})

describe('JR East Shinjuku Station', () => {
  const station: StationRef = {
    id: '4208',
    name: '新宿',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    shinjukuExtraction as GtfsPathwaysFeed,
    { id: '4208', name: '新宿' }
  )

  it('extracts exit groups and builds paper guide model for every exit of JR Shinjuku', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    expect(groups.length).toBe(10)

    for (const group of groups) {
      const elderlyScore = findBestElderlyRoute(graph, '4208P15', group.nodeIds)
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4208P15', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4208P15',
        exitNodeIds: group.nodeIds,
        preferredExitNodeIds: ['4208N4960', '4208N4987'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '1階', levelIndex: 1 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.length).toBeGreaterThan(0)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })

  it('finds direct Yamanote Line scheduled journey from Shibuya to JR Shinjuku without colliding with Toei Shinjuku', () => {
    const jrResult = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '渋谷',
      destinationName: '新宿',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })
    expect(jrResult.ok).toBe(true)
    if (!jrResult.ok) return
    expect(jrResult.leg.tripId).toBe('4200601G')
    expect(jrResult.leg.from.departureTime).toBe('07:06')
    expect(jrResult.leg.to.arrivalTime).toBe('07:13')
    expect(jrResult.leg.to.stationId).toBe('4208')

    const toeiResult = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '代々木',
      destinationName: '新宿',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })
    expect(toeiResult.ok).toBe(true)
    if (!toeiResult.ok) return
    expect(toeiResult.leg.to.stationId).toBe('428')

    const gyoenCourse = outingCoursePresetById.get('shibuya-shinjuku-gyoen')
    expect(gyoenCourse).toBeDefined()
    expect(gyoenCourse?.label).toBe('新宿御苑')
    expect(gyoenCourse?.arrivalStationId).toBe('4208')
  })
})

describe('JR East Tokyo Station', () => {
  const station: StationRef = {
    id: '4224',
    name: '東京',
    operator: '東日本旅客鉄道',
    line: '山手線',
  }

  const rawData = extractGtfsPathwaysStation(
    tokyoExtraction as GtfsPathwaysFeed,
    { id: '4224', name: '東京' }
  )

  it('extracts exit groups (excluding Shinkansen transfer gates) and builds paper guide model for every exit of Tokyo Station', () => {
    const graph = buildIndoorGraph(rawData)
    const groups = getStationExitGroups(graph)
    expect(groups.length).toBeGreaterThanOrEqual(15)

    for (const group of groups) {
      const elderlyScore = findBestElderlyRoute(graph, '4224P4', group.nodeIds)
      expect(elderlyScore).not.toBeNull()
      if (!elderlyScore) continue

      const stationGuide = buildGtfsStationGuideFromRoute(
        graph,
        station,
        { platformId: '4224P4', exitNodeId: elderlyScore.exitId },
        elderlyScore.route,
      )
      expect(stationGuide.ok).toBe(true)
      if (!stationGuide.ok) continue

      const model = buildHomeToGateGuideModel({
        guide: stationGuide.guide,
        graph,
        platformId: '4224P4',
        exitNodeIds: group.nodeIds,
        preferredExitNodeIds: ['4224N4954'],
        selectedRoute: elderlyScore.route,
        arrivalPlatformFloor: { label: '2階', levelIndex: 2 },
        humanizeWalkDistance: true,
        humanizeGateDirection: true,
      })

      expect(model.guide.steps.length).toBeGreaterThan(0)
      expect(model.carPositionLabel).toMatch(/\d+号車付近/)
    }
  })

  it('finds direct Yamanote Line scheduled journey from Shinagawa to Tokyo and registers preset', () => {
    const result = staticGtfsRailJourneyRepository.findDirectJourney({
      originName: '品川',
      destinationName: '東京',
      departureDate: '2026-09-21',
      departureTime: '07:00',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.leg.tripId).toBe('4210622G')
    expect(result.leg.from.departureTime).toBe('07:02')
    expect(result.leg.to.arrivalTime).toBe('07:15')
    expect(result.leg.routeName).toBe('山手線')

    const koukyoCourse = outingCoursePresetById.get('shinagawa-tokyo-koukyo-gaien')
    expect(koukyoCourse).toBeDefined()
    expect(koukyoCourse?.label).toBe('皇居外苑')
    expect(koukyoCourse?.arrivalStationId).toBe('4224')
  })

  it('orients Yamanote West-side vs East-side car numbers accurately and switches Shinagawa/Tokyo between standard and elevator-priority', () => {
    const shinjukuGraph = buildIndoorGraph(extractGtfsPathwaysStation(shinjukuExtraction as GtfsPathwaysFeed, { id: '4208', name: '新宿' }))
    const shinjukuRoute = findBestElderlyRoute(shinjukuGraph, '4208P15', ['4208N4960', '4208N4987'])!
    // Southeast Gate is at the south end of Platform 15 (near Car 10-11, never Car 1-3)
    const shinjukuCar = Number(estimatePlatformCarPositionLabel(shinjukuGraph, '4208P15', shinjukuRoute.originId)?.match(/\d+/)?.[0])
    expect(shinjukuCar).toBeGreaterThanOrEqual(9)

    const shibuyaGraph = buildIndoorGraph(extractGtfsPathwaysStation(shibuyaExtraction as GtfsPathwaysFeed, { id: '4205', name: '渋谷' }))
    const shibuyaRoute = findBestElderlyRoute(shibuyaGraph, '4205P2', ['4205N1534'])!
    // Hachiko elevator on Platform 2 is toward the north half (Car 2-4, never Car 8-11)
    const shibuyaCar = Number(estimatePlatformCarPositionLabel(shibuyaGraph, '4205P2', shibuyaRoute.originId)?.match(/\d+/)?.[0])
    expect(shibuyaCar).toBeLessThanOrEqual(5)

    const shinagawaGraph = buildIndoorGraph(extractGtfsPathwaysStation(shinagawaExtraction as GtfsPathwaysFeed, { id: '4230', name: '品川' }))
    const shinagawaStandard = findBestElderlyRoute(shinagawaGraph, '4230P3', ['4230N0005'], undefined, MOBILITY_PROFILES.balanced)!
    const shinagawaEvOnly = findBestElderlyRoute(shinagawaGraph, '4230P3', ['4230N0005'], undefined, MOBILITY_PROFILES['elevator-preferred'])!
    expect(shinagawaStandard.distanceMeters).toBeLessThan(120)
    expect(shinagawaStandard.escalators).toBeGreaterThanOrEqual(1)
    expect(shinagawaEvOnly.escalators).toBe(0)
    expect(shinagawaEvOnly.elevators).toBeGreaterThanOrEqual(2)

    const tokyoGraph = buildIndoorGraph(extractGtfsPathwaysStation(tokyoExtraction as GtfsPathwaysFeed, { id: '4224', name: '東京' }))
    const tokyoStandard = findBestElderlyRoute(tokyoGraph, '4224P4', ['4224N4954'], undefined, MOBILITY_PROFILES.balanced)!
    const tokyoEvOnly = findBestElderlyRoute(tokyoGraph, '4224P4', ['4224N4954'], undefined, MOBILITY_PROFILES['elevator-preferred'])!
    expect(tokyoStandard.escalators).toBe(1)
    expect(tokyoEvOnly.escalators).toBe(0)
    expect(tokyoEvOnly.elevators).toBeGreaterThanOrEqual(1)
  })
})
