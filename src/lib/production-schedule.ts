// Motor de cronogramas de producción: funciones puras, sin base de datos.
//
// Modelo
// - Una "tanda" es una placa que se imprime en una impresora.
// - Una tanda solo puede ARRANCAR dentro del horario de trabajo (alguien tiene
//   que cargar la placa). Si `overnight` está activo puede terminar fuera de
//   horario (impresión nocturna); si no, debe terminar antes del cierre.
// - El cronograma se recalcula siempre desde la realidad: lo que ya se imprimió,
//   lo que está imprimiendo y lo que falta, en orden de prioridad por impresora.

const MIN = 60_000;
const DAY = 1440;

/** Apertura y cierre en minutos desde la medianoche local, o null si no se trabaja. */
export type DayHours = [number, number] | null;

export interface WorkHours {
  /** Diferencia de la hora local contra UTC, en minutos (México centro: -360). */
  offsetMinutes: number;
  /** Índice 0 = domingo … 6 = sábado. */
  days: DayHours[];
  overnight: boolean;
}

export const DEFAULT_WORK_HOURS: WorkHours = {
  offsetMinutes: -360,
  days: [null, [540, 1080], [540, 1080], [540, 1080], [540, 1080], [540, 1080], [540, 840]],
  overnight: true,
};

export const WORK_HOURS_CONFIG_KEY = "production_work_hours";

export const parseHHMM = (value: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 24 || m > 59 || (h === 24 && m > 0)) return null;
  return h * 60 + m;
};

export const formatHHMM = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};

export const loadWorkHours = (config: Record<string, string>): WorkHours => {
  const raw = config[WORK_HOURS_CONFIG_KEY];
  if (!raw) return DEFAULT_WORK_HOURS;
  try {
    const parsed = JSON.parse(raw);
    const days: DayHours[] = [];
    for (let i = 0; i < 7; i++) {
      const d = parsed?.days?.[i];
      if (Array.isArray(d) && Number.isFinite(d[0]) && Number.isFinite(d[1]) && d[1] > d[0]) {
        days.push([Math.max(0, d[0]), Math.min(DAY, d[1])]);
      } else {
        days.push(null);
      }
    }
    const offset = Number(parsed?.offsetMinutes);
    return {
      offsetMinutes: Number.isFinite(offset) ? Math.max(-720, Math.min(840, Math.round(offset))) : DEFAULT_WORK_HOURS.offsetMinutes,
      days,
      overnight: parsed?.overnight !== false,
    };
  } catch {
    return DEFAULT_WORK_HOURS;
  }
};

export const serializeWorkHours = (hours: WorkHours): string => JSON.stringify(hours);

// ── Fechas locales ───────────────────────────────────────────────────────────

/** Índice entero del día local (días desde 1970 en hora local). */
const localDayIndex = (ms: number, hours: WorkHours) => Math.floor((Math.floor(ms / MIN) + hours.offsetMinutes) / DAY);

/** Minutos desde la medianoche local. */
export const localMinuteOfDay = (ms: number, hours: WorkHours) => {
  const local = Math.floor(ms / MIN) + hours.offsetMinutes;
  return ((local % DAY) + DAY) % DAY;
};

/** 0 = domingo … 6 = sábado, en hora local. */
export const localWeekday = (ms: number, hours: WorkHours) => (((localDayIndex(ms, hours) + 4) % 7) + 7) % 7;

/** Instante UTC (ms) de la medianoche local del día que contiene `ms`. */
export const localDayStart = (ms: number, hours: WorkHours) => (localDayIndex(ms, hours) * DAY - hours.offsetMinutes) * MIN;

/** "2026-12-19" en hora local. */
export const localDateKey = (ms: number, hours: WorkHours) => new Date(localDayStart(ms, hours) + hours.offsetMinutes * MIN + 12 * 60 * MIN).toISOString().slice(0, 10);

/** Instante UTC de una fecha "YYYY-MM-DD" + minutos del día, en hora local. */
export const fromLocal = (dateKey: string, minuteOfDay: number, hours: WorkHours): number => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const utcMidnight = Date.UTC(y!, (m || 1) - 1, d || 1);
  return utcMidnight + (minuteOfDay - hours.offsetMinutes) * MIN;
};

const WEEKDAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
export const weekdayName = (ms: number, hours: WorkHours) => WEEKDAYS[localWeekday(ms, hours)]!;
export const formatClock = (ms: number, hours: WorkHours) => formatHHMM(localMinuteOfDay(ms, hours));
export const formatDayClock = (ms: number, hours: WorkHours) => {
  const key = localDateKey(ms, hours);
  const [, m, d] = key.split("-");
  return `${weekdayName(ms, hours)} ${d}/${m} ${formatClock(ms, hours)}`;
};
export const addDays = (dateKey: string, days: number) => {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y!, (m || 1) - 1, (d || 1) + days)).toISOString().slice(0, 10);
};

export const formatDuration = (minutes: number) => {
  const total = Math.max(0, Math.round(minutes));
  if (total === 0) return "0 min";
  const d = Math.floor(total / DAY);
  const h = Math.floor((total % DAY) / 60);
  const m = total % 60;
  return [d ? `${d} d` : "", h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
};

// ── Horario de trabajo ───────────────────────────────────────────────────────

/**
 * Primer instante >= `fromMs` en el que se puede arrancar una tanda de
 * `durationMin` minutos respetando el horario de trabajo.
 */
export const nextAllowedStart = (fromMs: number, durationMin: number, hours: WorkHours): number => {
  let t = fromMs;
  for (let guard = 0; guard < 21; guard++) {
    const day = hours.days[localWeekday(t, hours)];
    const dayStart = localDayStart(t, hours);
    if (day) {
      const [open, close] = day;
      const minute = localMinuteOfDay(t, hours);
      if (minute < close) {
        const start = Math.max(t, dayStart + open * MIN);
        const startMinute = (start - dayStart) / MIN;
        if (startMinute < close) {
          if (hours.overnight) return start;
          const fits = startMinute + durationMin <= close;
          // Si la tanda dura más que toda la jornada nunca cabría: se arranca a la apertura.
          const neverFits = close - open < durationMin;
          if (fits || (neverFits && start === dayStart + open * MIN)) return start;
        }
      }
    }
    t = dayStart + DAY * MIN; // siguiente medianoche local
  }
  return fromMs;
};

// ── Tandas y cronograma ──────────────────────────────────────────────────────

export interface BatchSpec { pieces: number; minutes: number }

/** Divide `pieces` en placas de `perPlate`; la última puede ir incompleta y dura proporcionalmente. */
export const splitIntoBatches = (pieces: number, perPlate: number, minutesPerPlate: number): BatchSpec[] => {
  const total = Math.max(0, Math.floor(pieces));
  const plate = Math.max(1, Math.floor(perPlate));
  const out: BatchSpec[] = [];
  let left = total;
  while (left > 0) {
    const n = Math.min(plate, left);
    const minutes = n === plate ? Math.max(1, Math.round(minutesPerPlate)) : Math.max(1, Math.round((minutesPerPlate * n) / plate));
    out.push({ pieces: n, minutes });
    left -= n;
  }
  return out;
};

export type BatchStatus = "planned" | "printing" | "done" | "failed";

export interface PlanBatch {
  id: number;
  printerId: number;
  jobId: number;
  jobPriority: number;
  seq: number;
  estMinutes: number;
  status: BatchStatus;
  startedAt: number | null;
  holdUntil: number | null;
}

export interface PlannedSlot { start: number; end: number }

/** Fin esperado de una tanda en curso (si ya pasó, la impresora sigue ocupada hasta `now`). */
export const printingExpectedEnd = (b: { startedAt: number | null; estMinutes: number }) => (b.startedAt ?? 0) + b.estMinutes * MIN;

/** Rato en que una impresora está ocupada con otra cosa (no es de ningún pedido). */
export interface BusyBlock { printerId: number; start: number; end: number }

/**
 * Calcula inicio y fin de cada tanda pendiente. Por impresora: primero lo que
 * está imprimiendo, después las pendientes por prioridad de pedido y secuencia.
 * Las tandas no se parten: si no caben antes de un bloque de ocupación, esperan
 * a que termine.
 */
export const computePlan = (batches: PlanBatch[], now: number, hours: WorkHours, blocks: BusyBlock[] = []): Map<number, PlannedSlot> => {
  const result = new Map<number, PlannedSlot>();
  const printers = new Set(batches.map((b) => b.printerId));
  for (const printerId of printers) {
    const mine = batches.filter((b) => b.printerId === printerId);
    let busyUntil = now;
    for (const b of mine) {
      if (b.status === "printing") busyUntil = Math.max(busyUntil, printingExpectedEnd(b));
    }
    const queue = mine
      .filter((b) => b.status === "planned")
      .sort((a, b) => a.jobPriority - b.jobPriority || a.jobId - b.jobId || a.seq - b.seq || a.id - b.id);
    const mineBlocks = blocks.filter((x) => x.printerId === printerId && x.end > now).sort((a, b) => a.start - b.start);
    for (const b of queue) {
      let earliest = Math.max(busyUntil, b.holdUntil ?? 0);
      let start = nextAllowedStart(earliest, b.estMinutes, hours);
      for (let guard = 0; guard < 60; guard++) {
        const end = start + b.estMinutes * MIN;
        const clash = mineBlocks.find((x) => start < x.end && end > x.start);
        if (!clash) break;
        earliest = clash.end;
        start = nextAllowedStart(earliest, b.estMinutes, hours);
      }
      const end = start + b.estMinutes * MIN;
      result.set(b.id, { start, end });
      busyUntil = end;
    }
  }
  return result;
};

// ── Reparto automático entre impresoras ──────────────────────────────────────

export interface BalanceOption { printerId: number; piecesPerPlate: number; minutesPerPlate: number }
export interface BalanceLine { key: number | string; pieces: number; options: BalanceOption[] }

/** Duración de una placa con `pieces` piezas (la incompleta dura proporcionalmente). */
export const plateMinutes = (option: BalanceOption, pieces: number) =>
  pieces >= option.piecesPerPlate ? Math.max(1, Math.round(option.minutesPerPlate)) : Math.max(1, Math.round((option.minutesPerPlate * pieces) / option.piecesPerPlate));

/**
 * Reparte las piezas de cada pieza/producto entre las impresoras para que todas
 * terminen lo más parejo posible. Va placa por placa: cada placa se manda a la
 * impresora que la termina primero, contando lo que ya tiene pendiente.
 * `backlog` son los minutos que cada impresora ya tiene comprometidos.
 * Resultado: piezas por (línea, impresora). Siempre suma exactamente `pieces`.
 */
export const balanceAssignments = (lines: BalanceLine[], backlog: Record<number, number> = {}): Map<number | string, Map<number, number>> => {
  const finish = new Map<number, number>();
  const result = new Map<number | string, Map<number, number>>();
  const load = (printerId: number) => finish.get(printerId) ?? backlog[printerId] ?? 0;
  for (const line of lines) {
    const out = new Map<number, number>();
    const options = line.options.filter((o) => o.piecesPerPlate >= 1 && o.minutesPerPlate >= 1);
    for (const o of options) out.set(o.printerId, 0);
    let left = Math.max(0, Math.floor(line.pieces));
    while (left > 0 && options.length > 0) {
      let best = options[0]!;
      let bestEnd = Infinity;
      for (const o of options) {
        const n = Math.min(o.piecesPerPlate, left);
        const end = load(o.printerId) + plateMinutes(o, n);
        if (end < bestEnd - 1e-9) { best = o; bestEnd = end; }
      }
      const n = Math.min(best.piecesPerPlate, left);
      finish.set(best.printerId, bestEnd);
      out.set(best.printerId, (out.get(best.printerId) ?? 0) + n);
      left -= n;
    }
    result.set(line.key, out);
  }
  return result;
};
