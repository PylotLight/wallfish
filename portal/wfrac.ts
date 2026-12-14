/**
 * WF-RAC ("beaver" / Smart M-Air) LAN client for the wall portal — extracted
 * from wfrac-cli (https://github.com/PylotLight/wfrac-cli, MIT, same project):
 * the pure-Bun protocol core (airconStat blob codec + thermistor tables +
 * HTTP client for port 51443) with the CLI/config-file machinery trimmed.
 * Devices come from portal.json (type "wfrac": ip + aircon_id); identity is
 * stable-but-derived (no client.json to persist in a pod). Keep this file in
 * sync with wfrac-cli/src/{blob,temp_tables,client}.ts if the protocol
 * handling there changes.
 */
import { createHash } from "node:crypto";

const indoorTempList: number[] = [
  -30.0, -30.0, -30.0, -30.0, -30.0, -30.0, -30.0, -30.0, -30.0, -30.0, -30.0,
  -30.0, -30.0, -30.0, -30.0, -30.0, -29.0, -28.0, -27.0, -26.0, -25.0, -24.0,
  -23.0, -22.5, -22.0, -21.0, -20.0, -19.5, -19.0, -18.0, -17.5, -17.0, -16.5,
  -16.0, -15.0, -14.5, -14.0, -13.5, -13.0, -12.5, -12.0, -11.5, -11.0, -10.5,
  -10.0, -9.5, -9.0, -8.6, -8.3, -8.0, -7.5, -7.0, -6.5, -6.0, -5.6, -5.3, -5.0,
  -4.5, -4.0, -3.6, -3.3, -3.0, -2.6, -2.3, -2.0, -1.6, -1.3, -1.0, -0.5, 0.0,
  0.3, 0.6, 1.0, 1.3, 1.6, 2.0, 2.3, 2.6, 3.0, 3.2, 3.5, 3.7, 4.0, 4.3, 4.6,
  5.0, 5.3, 5.6, 6.0, 6.3, 6.6, 7.0, 7.2, 7.5, 7.7, 8.0, 8.3, 8.6, 9.0, 9.2,
  9.5, 9.7, 10.0, 10.3, 10.6, 11.0, 11.2, 11.5, 11.7, 12.0, 12.3, 12.6, 13.0,
  13.2, 13.5, 13.7, 14.0, 14.2, 14.5, 14.7, 15.0, 15.3, 15.6, 16.0, 16.2, 16.5,
  16.7, 17.0, 17.2, 17.5, 17.7, 18.0, 18.2, 18.5, 18.7, 19.0, 19.2, 19.5, 19.7,
  20.0, 20.2, 20.5, 20.7, 21.0, 21.2, 21.5, 21.7, 22.0, 22.2, 22.5, 22.7, 23.0,
  23.2, 23.5, 23.7, 24.0, 24.2, 24.5, 24.7, 25.0, 25.2, 25.5, 25.7, 26.0, 26.2,
  26.5, 26.7, 27.0, 27.2, 27.5, 27.7, 28.0, 28.2, 28.5, 28.7, 29.0, 29.2, 29.5,
  29.7, 30.0, 30.2, 30.5, 30.7, 31.0, 31.3, 31.6, 32.0, 32.2, 32.5, 32.7, 33.0,
  33.2, 33.5, 33.7, 34.0, 34.2, 34.5, 34.7, 35.0, 35.3, 35.6, 36.0, 36.2, 36.5,
  36.7, 37.0, 37.2, 37.5, 37.7, 38.0, 38.3, 38.6, 39.0, 39.2, 39.5, 39.7, 40.0,
  40.3, 40.6, 41.0, 41.2, 41.5, 41.7, 42.0, 42.3, 42.6, 43.0, 43.2, 43.5, 43.7,
  44.0, 44.3, 44.6, 45.0, 45.3, 45.6, 46.0, 46.2, 46.5, 46.7, 47.0, 47.3, 47.6,
  48.0, 48.3, 48.6, 49.0, 49.3, 49.6, 50.0, 50.3, 50.6, 51.0, 51.3, 51.6, 52.0,
];

const outdoorTempList: number[] = [
  -50.0, -50.0, -50.0, -50.0, -50.0, -48.9, -46.0, -44.0, -42.0, -41.0, -39.0,
  -38.0, -37.0, -36.0, -35.0, -34.0, -33.0, -32.0, -31.0, -30.0, -29.0, -28.5,
  -28.0, -27.0, -26.0, -25.5, -25.0, -24.0, -23.5, -23.0, -22.5, -22.0, -21.5,
  -21.0, -20.5, -20.0, -19.5, -19.0, -18.5, -18.0, -17.5, -17.0, -16.5, -16.0,
  -15.5, -15.0, -14.6, -14.3, -14.0, -13.5, -13.0, -12.6, -12.3, -12.0, -11.5,
  -11.0, -10.6, -10.3, -10.0, -9.6, -9.3, -9.0, -8.6, -8.3, -8.0, -7.6, -7.3,
  -7.0, -6.6, -6.3, -6.0, -5.6, -5.3, -5.0, -4.6, -4.3, -4.0, -3.7, -3.5, -3.2,
  -3.0, -2.6, -2.3, -2.0, -1.7, -1.5, -1.2, -1.0, -0.6, -0.3, 0.0, 0.2, 0.5,
  0.7, 1.0, 1.3, 1.6, 2.0, 2.2, 2.5, 2.7, 3.0, 3.2, 3.5, 3.7, 4.0, 4.2, 4.5,
  4.7, 5.0, 5.2, 5.5, 5.7, 6.0, 6.2, 6.5, 6.7, 7.0, 7.2, 7.5, 7.7, 8.0, 8.2,
  8.5, 8.7, 9.0, 9.2, 9.5, 9.7, 10.0, 10.2, 10.5, 10.7, 11.0, 11.2, 11.5, 11.7,
  12.0, 12.2, 12.5, 12.7, 13.0, 13.2, 13.5, 13.7, 14.0, 14.2, 14.4, 14.6, 14.8,
  15.0, 15.2, 15.5, 15.7, 16.0, 16.2, 16.5, 16.7, 17.0, 17.2, 17.5, 17.7, 18.0,
  18.2, 18.5, 18.7, 19.0, 19.2, 19.4, 19.6, 19.8, 20.0, 20.2, 20.5, 20.7, 21.0,
  21.2, 21.5, 21.7, 22.0, 22.2, 22.5, 22.7, 23.0, 23.2, 23.5, 23.7, 24.0, 24.2,
  24.5, 24.7, 25.0, 25.2, 25.5, 25.7, 26.0, 26.2, 26.5, 26.7, 27.0, 27.2, 27.5,
  27.7, 28.0, 28.2, 28.5, 28.7, 29.0, 29.2, 29.5, 29.7, 30.0, 30.2, 30.5, 30.7,
  31.0, 31.3, 31.6, 32.0, 32.2, 32.5, 32.7, 33.0, 33.2, 33.5, 33.7, 34.0, 34.3,
  34.6, 35.0, 35.2, 35.5, 35.7, 36.0, 36.3, 36.6, 37.0, 37.2, 37.5, 37.7, 38.0,
  38.3, 38.6, 39.0, 39.3, 39.6, 40.0, 40.3, 40.6, 41.0, 41.3, 41.6, 42.0, 42.3,
  42.6, 43.0,
];

export type Mode = "auto" | "dry" | "cool" | "fan" | "heat";
export const MODE_INDEX: Record<Mode, number> = {
  auto: 0,
  dry: 1,
  cool: 2,
  fan: 3,
  heat: 4,
};
const MODE_BY_INDEX: Mode[] = ["auto", "dry", "cool", "fan", "heat"];

// Receive-state fan bits (state[3] & 0x0f) <-> human fan setting.
const FAN_FROM_BITS: Record<number, string> = {
  0x07: "auto",
  0x00: "1",
  0x01: "2",
  0x02: "3",
  0x06: "4",
};
export const FAN_TO_BITS: Record<string, number> = {
  auto: 0x07,
  "1": 0x00,
  "2": 0x01,
  "3": 0x02,
  "4": 0x06,
};

/** CRC16-CCITT: poly 0x1021, init 0xFFFF, no reflection, no final XOR. */
export function crc16Ccitt(data: Uint8Array): number {
  let crc = 0xffff;
  for (const b of data) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc;
}

export interface DecodedState {
  operation: boolean;
  mode: Mode;
  presetTempC: number;
  indoorTempC: number | null;
  outdoorTempC: number | null;
  fan: string;
  vaneUD: number;
  swingUD: boolean;
  compressorDemand: boolean;
  defrost: boolean;
  errorCode: number;
  energyKwhThisRun: number | null;
  /** Raw 18-byte RECEIVE state block (for building commands). */
  receiveState: number[];
  /** Raw variable segments from the RECEIVE trailer: [code, sel, op2, op3]. */
  segments: number[][];
  /** Raw blob length. */
  rawLength: number;
}

export function decodeBlob(raw: Uint8Array): DecodedState {
  if (raw.length < 25)
    throw new Error(`airconStat blob too short (${raw.length}B)`);
  const cmdSegCount = raw[18];
  const rxStart = cmdSegCount * 4 + 21;
  const st = Array.from(raw.subarray(rxStart, rxStart + 18));
  if (st.length < 18 || rxStart + 18 >= raw.length) {
    throw new Error("airconStat blob: RECEIVE block out of bounds");
  }
  const rxSegCount = raw[rxStart + 18];
  const segments: number[][] = [];
  for (let i = 0; i < rxSegCount; i++) {
    const o = rxStart + 19 + i * 4;
    if (o + 4 > raw.length) break;
    segments.push([raw[o], raw[o + 1], raw[o + 2], raw[o + 3]]);
  }

  let indoorRaw: number | null = null;
  let outdoorRaw: number | null = null;
  let energyKwh: number | null = null;
  for (const [code, sel, op2, op3] of segments) {
    if (code === 0x80 && sel === 0x20)
      indoorRaw = op2; // indoor air temp
    else if (code === 0x80 && sel === 0x10)
      outdoorRaw = op2; // outdoor air temp
    else if (code === 0x94) energyKwh = ((op3 << 8) | op2) * 0.25;
  }
  // State byte 5 is the room temp the unit is working with; same raw value
  // as the pushed indoor segment. Prefer the segment, fall back to state.
  const indoor = indoorRaw ?? st[5];

  return {
    operation: (st[2] & 0x03) === 1,
    mode: MODE_BY_INDEX[(st[2] & 0x3c) >> 2] ?? "auto",
    presetTempC: st[4] / 2,
    indoorTempC: indoorTempList[indoor] ?? null,
    outdoorTempC:
      outdoorRaw !== null ? (outdoorTempList[outdoorRaw] ?? null) : null,
    fan: FAN_FROM_BITS[st[3] & 0x0f] ?? `0x${(st[3] & 0x0f).toString(16)}`,
    vaneUD: (st[3] & 0xf0) >> 4,
    swingUD: (st[2] & 0xc0) === 0x40,
    compressorDemand: (st[9] & 0x02) !== 0,
    defrost: (st[9] & 0x01) !== 0,
    errorCode: st[6],
    energyKwhThisRun: energyKwh,
    receiveState: st,
    segments,
    rawLength: raw.length,
  };
}

function encodeBlock(state18: number[]): Uint8Array {
  // state + segCount=1 + sentinel segment [0xFF,0xFF,0xFF,0xFF] + CRC16 LE
  const body = new Uint8Array(23);
  body.set(state18, 0);
  body[18] = 1;
  body.set([0xff, 0xff, 0xff, 0xff], 19);
  const crc = crc16Ccitt(body);
  const block = new Uint8Array(25);
  block.set(body, 0);
  block[23] = crc & 0xff;
  block[24] = (crc >> 8) & 0xff;
  return block;
}

export interface StateChanges {
  operation?: boolean;
  mode?: Mode;
  presetTempC?: number;
  fan?: string; // "auto" | "1".."4"
}

/**
 * Build a setAirconStat blob (command block + receive echo block, 50B)
 * from the unit's current RECEIVE state, applying only the requested
 * changes with their set-bits. Mirrors the official app's encoding:
 * command[5]=0xFF (leave internal room sensor), read-only bytes zeroed,
 * byte12 keeps current bits plus app set-bits (0x8a).
 */
interface ReceiveFields {
  operation: boolean;
  modeIdx: number; // doc encoding: auto0 dry1 cool2 fan3 heat4 (bits <<2)
  presetTempC: number;
  fan: string;
  windUD: number; // 0 = swing/auto, 1..4 = vane position
  windLR: number; // 0 = auto, 1..7 = vane position
  entrust: boolean;
  coolHotJudge: boolean;
  modelNrRaw: number;
  modelNrGroup: number; // pywfrac grouping: raw5->0, raw3/4/6->2, else index in [0,1,2] or -1
  vacant: boolean;
  selfCleanOperation: boolean;
  selfCleanReset: boolean;
}

const RCV_MODE_BITS: Record<string, number> = {
  auto: 0,
  dry: 4,
  cool: 8,
  fan: 12,
  heat: 16,
};

function decodeReceiveFields(recv: number[]): ReceiveFields {
  const modelNrRaw = recv[0] & 0x7f;
  let modelNrGroup: number;
  if (modelNrRaw === 5) modelNrGroup = 0;
  else if ([3, 4, 6].includes(modelNrRaw)) modelNrGroup = 2;
  else modelNrGroup = [0, 1, 2].indexOf(modelNrRaw);
  const windUD =
    (recv[2] & 0xc0) === 0x40 ? 0 : [0, 16, 32, 48].indexOf(recv[3] & 0xf0) + 1;
  const windLR =
    (recv[12] & 0x03) === 1
      ? 0
      : [0, 1, 2, 3, 4, 5, 6].indexOf(recv[11] & 0x1f) + 1;
  return {
    operation: (recv[2] & 0x03) === 1,
    modeIdx: (recv[2] & 0x3c) >> 2,
    presetTempC: recv[4] / 2,
    fan: FAN_FROM_BITS[recv[3] & 0x0f] ?? "auto",
    windUD,
    windLR,
    entrust: (recv[12] & 0x0c) === 0x04,
    coolHotJudge: (recv[8] & 0x08) === 0,
    modelNrRaw,
    modelNrGroup,
    vacant: (recv[10] & 0x01) !== 0,
    selfCleanOperation: (recv[15] & 0x01) !== 0,
    selfCleanReset: (recv[10] & 0x04) !== 0,
  };
}

/**
 * Encode the RECEIVE-half echo block the way field-proven clients do:
 * re-encode from decoded fields, crucially with byte0 = modelNrRaw
 * (signature bit stripped). Copying the device's byte0 (0x81) verbatim
 * is rejected by the module with result 12.
 */
function buildReceiveEcho(f: ReceiveFields): number[] {
  const out = new Array<number>(18).fill(0);
  out[5] = 0xff;
  if (f.operation) out[2] |= 0x01;
  const modeName = MODE_BY_INDEX[f.modeIdx] ?? "auto";
  out[2] |= RCV_MODE_BITS[modeName] ?? 0;
  out[3] |= FAN_TO_BITS[f.fan] ?? 0x07;
  if (f.windUD === 0) out[2] |= 64;
  else if (f.windUD >= 2 && f.windUD <= 4) out[3] |= (f.windUD - 1) * 16;
  if (f.windLR === 0) out[12] |= 1;
  else if (f.windLR >= 1 && f.windLR <= 7) out[11] |= f.windLR - 1;
  out[4] |= Math.round(f.presetTempC * 2);
  if (f.entrust) out[12] |= 4;
  if (!f.coolHotJudge) out[8] |= 8;
  out[0] |= f.modelNrRaw;
  if (f.modelNrGroup === 1 && f.vacant) out[10] |= 1;
  if (f.modelNrGroup === 1 || f.modelNrGroup === 2) {
    out[12] |= f.selfCleanOperation ? 144 : 128;
  }
  return out;
}

export function buildSetBlob(
  currentReceiveState: number[],
  changes: StateChanges,
): Uint8Array {
  const recv = currentReceiveState;
  if (recv.length !== 18)
    throw new Error(`receive state must be 18 bytes, got ${recv.length}`);
  const cmd = new Array<number>(18).fill(0);

  const modeIdx = changes.mode
    ? MODE_INDEX[changes.mode]
    : (recv[2] & 0x3c) >> 2;
  const on = changes.operation ?? (recv[2] & 0x03) === 1;
  // DB0: swing value (preserve) | swing set-bit | mode set-bit | mode | power set-bit | power
  cmd[2] =
    (recv[2] & 0x40) | 0x80 | 0x20 | (modeIdx << 2) | 0x02 | (on ? 0x01 : 0x00);
  // DB1: vane UD position (preserve) | vane set-bit | fan set-bit | fan value
  const fanBits =
    changes.fan !== undefined ? FAN_TO_BITS[changes.fan] : recv[3] & 0x0f;
  if (fanBits === undefined)
    throw new Error(`unknown fan setting: ${changes.fan}`);
  cmd[3] = (recv[3] & 0x30) | 0x80 | 0x08 | fanBits;
  // DB2: setpoint set-bit | value (0.5C steps)
  const preset = changes.presetTempC ?? recv[4] / 2;
  cmd[4] = 0x80 | Math.round(preset * 2);
  // DB3: 0xFF = leave the unit's internal room-temperature sensor alone
  cmd[5] = 0xff;
  // DB6 bit3: carry the cool/hot-judge state back. Omitting it (0x00) makes
  // the indoor MCU decline the whole frame (result 12) on this unit, even
  // though the official app's frames have it clear — verified A/B live.
  if ((recv[8] & 0x08) !== 0) cmd[8] |= 0x08;
  // Extended bytes: horizontal vane (LR) masks + entrust + self-clean bits.
  // CMD_WIND_LR_MASKS: LR -> (byte12 mask, byte11 mask). Copying the raw
  // receive bytes here instead is declined by the indoor MCU (result 12).
  const cur = decodeReceiveFields(recv);
  const LR_MASKS: Record<number, [number, number]> = {
    0: [3, 16],
    1: [2, 16],
    2: [2, 17],
    3: [2, 18],
    4: [2, 19],
    5: [2, 20],
    6: [2, 21],
    7: [2, 22],
  };
  const [lrMask12, lrMask11] = LR_MASKS[cur.windLR] ?? LR_MASKS[0];
  cmd[11] |= lrMask11;
  cmd[12] |= lrMask12;
  cmd[12] |= cur.entrust ? 12 : 8;
  if (cur.modelNrGroup === 1 && cur.vacant) cmd[10] |= 1;
  if (cur.modelNrGroup === 1 || cur.modelNrGroup === 2) {
    if (cur.selfCleanReset) cmd[10] |= 4;
    cmd[12] |= cur.selfCleanOperation ? 144 : 128;
  }

  // Receive-half echo: re-encoded from (desired) fields, NOT a verbatim
  // copy of the device state — byte0 must be modelNrRaw (signature stripped).
  const desired: ReceiveFields = {
    ...decodeReceiveFields(recv),
    operation: on,
    modeIdx,
    presetTempC: preset,
    fan: changes.fan ?? decodeReceiveFields(recv).fan,
  };
  const out = new Uint8Array(50);
  out.set(encodeBlock(cmd), 0);
  out.set(encodeBlock(buildReceiveEcho(desired)), 25);
  return out;
}

export function blobToBase64(raw: Uint8Array): string {
  return Buffer.from(raw).toString("base64");
}

export function base64ToBlob(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

// ---------------------------------------------------------------- client
export const WF_PORT = 51443;
const MIN_INTERVAL_MS = 1100; // module is single-threaded; >=1s between requests

export const WF_MODES: Mode[] = ["auto", "cool", "heat", "dry", "fan"];
export const WF_FANS = ["auto", "1", "2", "3", "4"];

export interface WfracStatus extends DecodedState {
  firmType?: string;
  wirelessFirmVer?: string;
  mcuFirmVer?: string;
  ledStat?: number;
  timezone?: string;
  expires?: number;
}

export interface WfracIdentity {
  deviceId: string;
  operatorId: string;
}

/**
 * Stable identity without on-disk state: reads (apiVer 1.0) accept any
 * operatorId (verified live), writes use operatorId = airconId (V2), and
 * deviceId only keys the ~60s write-lock — so a fixed derived value is fine
 * and survives pod restarts. Override with WFRAC_DEVICE_ID /
 * WFRAC_OPERATOR_ID if you run several portals against the same units.
 */
export function defaultWfracIdentity(): WfracIdentity {
  const h = createHash("sha256")
    .update("wall-portal-wfrac-operator")
    .digest("hex");
  const derived = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return {
    deviceId: process.env.WFRAC_DEVICE_ID || "wall-portal-wfrac",
    operatorId: process.env.WFRAC_OPERATOR_ID || derived,
  };
}

const lastRequestAt = new Map<string, number>();
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function throttle(host: string): Promise<void> {
  const wait = MIN_INTERVAL_MS - (Date.now() - (lastRequestAt.get(host) ?? 0));
  if (wait > 0) await sleepMs(wait);
  lastRequestAt.set(host, Date.now());
}

export class WfracClient {
  constructor(private identity: WfracIdentity = defaultWfracIdentity()) {}

  private async post(
    ip: string,
    command: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, any>> {
    await throttle(ip);
    const url = `http://${ip}:${WF_PORT}/beaver/command/${command}`;
    let resp: Response;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "okhttp/5.1.0",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      throw new Error(
        `${command} to ${ip} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    const text = await resp.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        `${command} to ${ip}: HTTP ${resp.status}, non-JSON body: ${text.slice(0, 120)}`,
      );
    }
    if (resp.status !== 200 || json.result !== 0) {
      throw new Error(
        `${command} to ${ip}: HTTP ${resp.status} result=${json.result} ` +
          `(1/11/12=refused/write-locked, 2=bad request/unknown operator, 20=wrong api format)`,
      );
    }
    return json;
  }

  private envelope(command: string, apiVer: string, operatorId: string) {
    return {
      apiVer,
      command,
      deviceId: this.identity.deviceId,
      operatorId,
      timestamp: Math.floor(Date.now() / 1000),
    };
  }

  /** airconId for an IP (getDeviceInfo); needed when the registry has none. */
  async resolveAirconId(ip: string, known?: string): Promise<string> {
    if (known) return known.replace(/:/g, "").toLowerCase();
    const body = this.envelope(
      "getDeviceInfo",
      "1.0",
      this.identity.operatorId,
    );
    const json = await this.post(ip, "getDeviceInfo", body);
    const id = json.contents?.airconId;
    if (!id)
      throw new Error(`getDeviceInfo from ${ip}: no airconId in response`);
    return id;
  }

  async status(ip: string, knownAirconId?: string): Promise<WfracStatus> {
    const airconId = await this.resolveAirconId(ip, knownAirconId);
    const body = {
      ...this.envelope("getAirconStat", "1.0", this.identity.operatorId),
      contents: { airconId },
    };
    const json = await this.post(ip, "getAirconStat", body);
    const c = json.contents ?? {};
    return {
      ...decodeBlob(base64ToBlob(c.airconStat)),
      firmType: c.firmType,
      wirelessFirmVer: c.wireless?.firmVer,
      mcuFirmVer: c.mcu?.firmVer,
      ledStat: c.ledStat,
      timezone: c.timezone,
      expires: c.expires,
    };
  }

  /**
   * Apply changes (V2 write format). A successful write takes a ~60s
   * exclusive lock keyed by deviceId, so writes from another client (phone
   * app) may be refused (result 1/11/12). Unlike the CLI we do NOT wait the
   * lock out for minutes: retry only within maxWaitMs, then fail with a
   * "busy" error the UI can show. Returns verified status after the write.
   */
  async setState(
    ip: string,
    changes: StateChanges,
    knownAirconId?: string,
    maxWaitMs = 12_000,
  ): Promise<WfracStatus> {
    const airconId = await this.resolveAirconId(ip, knownAirconId);
    const deadline = Date.now() + maxWaitMs;
    for (;;) {
      const before = await this.status(ip, airconId);
      const blob = buildSetBlob(before.receiveState, changes);
      const body = {
        ...this.envelope("setAirconStat", "2.0", airconId),
        opemode: 0,
        contents: { airconId, airconStat: blobToBase64(blob) },
      };
      try {
        await this.post(ip, "setAirconStat", body);
        break;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/result=(1|11|12)\b/.test(msg)) throw e;
        const nowS = Math.floor(Date.now() / 1000);
        const st = await this.status(ip, airconId).catch(() => null);
        const waitS =
          st?.expires && st.expires > nowS ? st.expires - nowS + 1 : 12;
        if (Date.now() + waitS * 1000 > deadline)
          throw new Error(
            `aircon busy (write-locked by another client, ~${waitS}s) — try again shortly`,
          );
        await sleepMs(waitS * 1000);
      }
    }
    return this.status(ip, airconId);
  }
}
