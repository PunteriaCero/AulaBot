export const CHIP_FAMILIES = ['ESP32', 'ESP32-S2', 'ESP32-S3', 'ESP32-C3', 'ESP32-C6'] as const;
export type ChipFamily = (typeof CHIP_FAMILIES)[number];
export type BoardProfileId =
  | 'esp32-devkitc-v4'
  | 'esp32-s2-devkitm-1-n4r2'
  | 'esp32-s3-devkitc-1-v1-1-n16r8'
  | 'esp32-c3-devkitm-1-v1-mini-1'
  | 'esp32-c6-devkitc-1-v1-2';

export interface BoardHeaderPin {
  label: string;
  gpio?: number;
}

export interface BoardHeader {
  name: string;
  pins: readonly BoardHeaderPin[];
}

export interface BoardProfile {
  id: BoardProfileId;
  family: ChipFamily;
  name: string;
  module: string;
  headers: readonly [BoardHeader, BoardHeader];
  forbiddenPins: readonly number[];
  inputOnlyPins: readonly number[];
  strappingPins: readonly number[];
  adcPins: readonly number[];
  pwmChannels: number;
}

const gpio = (number: number, label = `IO${number}`): BoardHeaderPin => ({ label, gpio: number });
const pin = (label: string): BoardHeaderPin => ({ label });

export const BOARD_PROFILES = [
  {
    id: 'esp32-devkitc-v4',
    family: 'ESP32',
    name: 'ESP32-DevKitC V4',
    module: 'ESP32-WROOM-32E',
    headers: [
      { name: 'J2', pins: [pin('3V3'), pin('EN'), gpio(36, 'VP'), gpio(39, 'VN'), gpio(34), gpio(35), gpio(32), gpio(33), gpio(25), gpio(26), gpio(27), gpio(14), gpio(12), pin('GND'), gpio(13), gpio(9, 'D2'), gpio(10, 'D3'), gpio(11, 'CMD'), pin('5V')] },
      { name: 'J3', pins: [pin('GND'), gpio(23), gpio(22), gpio(1, 'TX'), gpio(3, 'RX'), gpio(21), pin('GND'), gpio(19), gpio(18), gpio(5), gpio(17), gpio(16), gpio(4), gpio(0), gpio(2), gpio(15), gpio(8, 'D1'), gpio(7, 'D0'), gpio(6, 'CLK')] },
    ],
    forbiddenPins: [6, 7, 8, 9, 10, 11],
    inputOnlyPins: [34, 35, 36, 37, 38, 39],
    strappingPins: [0, 2, 5, 12, 15],
    adcPins: [32, 33, 34, 35, 36, 39],
    pwmChannels: 16,
  },
  {
    id: 'esp32-s2-devkitm-1-n4r2',
    family: 'ESP32-S2',
    name: 'ESP32-S2-DevKitM-1 V1',
    module: 'ESP32-S2-MINI-2-N4R2',
    headers: [
      { name: 'J1', pins: [pin('3V3'), gpio(0), gpio(1), gpio(2), gpio(3), gpio(4), gpio(5), gpio(6), gpio(7), gpio(8), gpio(9), gpio(10), gpio(11), gpio(12), gpio(13), gpio(14), gpio(15), gpio(16), gpio(17), pin('5V'), pin('GND')] },
      { name: 'J3', pins: [pin('GND'), pin('RST'), gpio(46), gpio(45), gpio(44, 'RX'), gpio(43, 'TX'), gpio(42), gpio(41), gpio(40), gpio(39), gpio(38), gpio(37), gpio(36), gpio(35), gpio(34), gpio(33), gpio(26), gpio(21), gpio(20, 'USB D+'), gpio(19, 'USB D-'), gpio(18)] },
    ],
    forbiddenPins: [26],
    inputOnlyPins: [46],
    strappingPins: [0, 45],
    adcPins: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    pwmChannels: 8,
  },
  {
    id: 'esp32-s3-devkitc-1-v1-1-n16r8',
    family: 'ESP32-S3',
    name: 'ESP32-S3-DevKitC-1 v1.1',
    module: 'ESP32-S3-WROOM-1-N16R8',
    headers: [
      { name: 'J1', pins: [pin('3V3'), pin('3V3'), pin('EN'), gpio(4), gpio(5), gpio(6), gpio(7), gpio(15), gpio(16), gpio(17), gpio(18), gpio(8), gpio(3), gpio(46), gpio(9), gpio(10), gpio(11), gpio(12), gpio(13), gpio(14), pin('5V'), pin('GND')] },
      { name: 'J3', pins: [pin('GND'), gpio(43, 'TX'), gpio(44, 'RX'), gpio(1), gpio(2), gpio(42), gpio(41), gpio(40), gpio(39), gpio(38), gpio(37), gpio(36), gpio(35), gpio(0), gpio(45), gpio(48), gpio(47), gpio(21), gpio(20, 'USB D+'), gpio(19, 'USB D-'), pin('GND'), pin('GND')] },
    ],
    forbiddenPins: [35, 36, 37],
    inputOnlyPins: [46],
    strappingPins: [0, 45, 46],
    adcPins: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    pwmChannels: 8,
  },
  {
    id: 'esp32-c3-devkitm-1-v1-mini-1',
    family: 'ESP32-C3',
    name: 'ESP32-C3-DevKitM-1 V1',
    module: 'ESP32-C3-MINI-1',
    headers: [
      { name: 'J1', pins: [pin('GND'), pin('3V3'), pin('3V3'), gpio(2), gpio(3), pin('GND'), pin('RST'), pin('GND'), gpio(0), gpio(1), gpio(10), pin('GND'), pin('5V'), pin('5V'), pin('GND')] },
      { name: 'J3', pins: [pin('GND'), gpio(21, 'TX'), gpio(20, 'RX'), pin('GND'), gpio(9), gpio(8), pin('GND'), gpio(7), gpio(6), gpio(5), gpio(4), pin('GND'), gpio(18, 'USB D-'), gpio(19, 'USB D+'), pin('GND')] },
    ],
    forbiddenPins: [],
    inputOnlyPins: [],
    strappingPins: [2, 8, 9],
    adcPins: [0, 1, 2, 3, 4],
    pwmChannels: 6,
  },
  {
    id: 'esp32-c6-devkitc-1-v1-2',
    family: 'ESP32-C6',
    name: 'ESP32-C6-DevKitC-1',
    module: 'ESP32-C6-WROOM-1',
    headers: [
      { name: 'J1', pins: [pin('3V3'), pin('RST'), gpio(4), gpio(5), gpio(6), gpio(7), gpio(0), gpio(1), gpio(8), gpio(10), gpio(11), gpio(2), gpio(3), pin('5V'), pin('GND'), pin('NC')] },
      { name: 'J3', pins: [pin('GND'), gpio(16, 'TX'), gpio(17, 'RX'), gpio(15), gpio(23), gpio(22), gpio(21), gpio(20), gpio(19), gpio(18), gpio(9), pin('GND'), gpio(13, 'USB D+'), gpio(12, 'USB D-'), pin('GND'), pin('NC')] },
    ],
    forbiddenPins: [],
    inputOnlyPins: [],
    strappingPins: [4, 5, 8, 9, 15],
    adcPins: [0, 1, 2, 3, 4, 5, 6],
    pwmChannels: 6,
  },
] as const satisfies readonly BoardProfile[];

export const DEFAULT_BOARD_PROFILE_ID: BoardProfileId = 'esp32-devkitc-v4';

export function isChipFamily(value: unknown): value is ChipFamily {
  return CHIP_FAMILIES.some((family) => family === value);
}

export function isBoardProfileId(value: unknown): value is BoardProfileId {
  return BOARD_PROFILES.some((profile) => profile.id === value);
}

export function getBoardProfile(profileId: BoardProfileId): BoardProfile {
  const profile = BOARD_PROFILES.find((item) => item.id === profileId);
  if (!profile) throw new Error('perfil_de_placa_invalido');
  return profile;
}

export function getBoardProfileForFamily(family: ChipFamily): BoardProfile {
  const profile = BOARD_PROFILES.find((item) => item.family === family);
  if (!profile) throw new Error('perfil_de_placa_no_disponible');
  return profile;
}
