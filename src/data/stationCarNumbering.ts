export interface PlatformCarNumbering {
  /** Number of cars in the train formation serving this platform. */
  totalCars: number
  /**
   * Whether Car 1 stops at the lower-coordinate end ('ascending', i.e. south/west)
   * or higher-coordinate end ('descending', i.e. north/east) of the platform's primary axis.
   */
  direction: 'ascending' | 'descending'
}

/**
 * Station-level car-numbering orientation metadata.
 * - Toei Oedo Line (8 cars): Car 1 leads toward Tochomae (via Roppongi/Shinjuku), Car 8 leads toward Hikarigaoka.
 * - JR Yamanote Line (11 cars): Outer-loop (clockwise) trains have Car 1 at the front and Car 11 at the rear.
 *   Consequently, East-side stations (Shinagawa, Takanawa Gateway, Tokyo) have Car 1 at the south end ('ascending'),
 *   whereas West-side stations (Shibuya, Shinjuku, Ikebukuro) have Car 1 at the north end ('descending').
 */
export const stationCarNumberingByStationId: Readonly<Record<string, PlatformCarNumbering>> = {
  // Toei Oedo Line (8 cars)
  '402': { totalCars: 8, direction: 'descending' }, // 新宿西口
  '403': { totalCars: 8, direction: 'ascending' },  // 東新宿
  '410': { totalCars: 8, direction: 'ascending' },  // 上野御徒町
  '421': { totalCars: 8, direction: 'ascending' },  // 大門
  '422': { totalCars: 8, direction: 'ascending' },  // 赤羽橋
  '423': { totalCars: 8, direction: 'descending' }, // 麻布十番
  '424': { totalCars: 8, direction: 'ascending' },  // 六本木
  '425': { totalCars: 8, direction: 'ascending' },  // 青山一丁目
  '426': { totalCars: 8, direction: 'ascending' },  // 国立競技場
  '427': { totalCars: 8, direction: 'ascending' },  // 代々木
  '428': { totalCars: 8, direction: 'ascending' },  // 新宿
  '429': { totalCars: 8, direction: 'ascending' },  // 都庁前

  // JR East Yamanote Line (11 cars)
  '4229': { totalCars: 11, direction: 'ascending' },  // 高輪ゲートウェイ（南=1号車・北=11号車）
  '4230': { totalCars: 11, direction: 'ascending' },  // 品川（南=1号車・北=11号車）
  '4224': { totalCars: 11, direction: 'ascending' },  // 東京（南=1号車・北=11号車）
  '4205': { totalCars: 11, direction: 'descending' }, // 渋谷（北=1号車・南=11号車）
  '4208': { totalCars: 11, direction: 'descending' }, // 新宿（北=1号車・南=11号車）
  '4212': { totalCars: 11, direction: 'descending' }, // 池袋（北=1号車・南=11号車）
}
