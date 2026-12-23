import { describe, test, expect } from "bun:test";
import {
  DEFAULT_WORK_HOURS,
  type PlanBatch,
  addDays,
  computePlan,
  formatDayClock,
  formatDuration,
  fromLocal,
  loadWorkHours,
  localDateKey,
  localMinuteOfDay,
  localWeekday,
  nextAllowedStart,
  parseHHMM,
  serializeWorkHours,
  splitIntoBatches,
  WORK_HOURS_CONFIG_KEY,
} from "../src/lib/production-schedule";

const H = DEFAULT_WORK_HOURS; // México centro (UTC-6), lun-vie 9-18, sáb 9-14, domingo cerrado, impresión nocturna permitida
const MIN = 60_000;
// 2026-12-18 es viernes, 19 sábado, 20 domingo, 21 lunes.
const at = (date: string, hhmm: string) => fromLocal(date, parseHHMM(hhmm)!, H);

describe("fechas locales", () => {
  test("ida y vuelta de hora local", () => {
    const t = at("2026-12-18", "10:30");
    expect(localDateKey(t, H)).toBe("2026-12-18");
    expect(localMinuteOfDay(t, H)).toBe(630);
    expect(localWeekday(t, H)).toBe(5);
    expect(new Date(t).toISOString()).toBe("2026-12-18T16:30:00.000Z");
  });

  test("después de las 18:00 UTC-6 ya es otro día en UTC pero no en local", () => {
    const t = at("2026-12-18", "23:30");
    expect(localDateKey(t, H)).toBe("2026-12-18");
    expect(new Date(t).toISOString()).toBe("2026-12-19T05:30:00.000Z");
  });

  test("formatos legibles", () => {
    expect(formatDayClock(at("2026-12-19", "14:05"), H)).toBe("sáb 19/12 14:05");
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(135)).toBe("2 h 15 min");
    expect(formatDuration(1500)).toBe("1 d 1 h");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(parseHHMM("9:05")).toBe(545);
    expect(parseHHMM("25:00")).toBeNull();
  });
});

describe("horario de trabajo", () => {
  test("dentro del horario arranca de inmediato", () => {
    const t = at("2026-12-18", "10:00");
    expect(nextAllowedStart(t, 60, H)).toBe(t);
  });

  test("antes de abrir espera a la apertura", () => {
    expect(nextAllowedStart(at("2026-12-18", "07:00"), 60, H)).toBe(at("2026-12-18", "09:00"));
  });

  test("después del cierre pasa al siguiente día laboral", () => {
    expect(nextAllowedStart(at("2026-12-18", "18:30"), 60, H)).toBe(at("2026-12-19", "09:00"));
  });

  test("el sábado cierra a las 14:00 y el domingo no se trabaja", () => {
    expect(nextAllowedStart(at("2026-12-19", "14:30"), 60, H)).toBe(at("2026-12-21", "09:00"));
    expect(nextAllowedStart(at("2026-12-20", "12:00"), 60, H)).toBe(at("2026-12-21", "09:00"));
  });

  test("sin impresión nocturna la tanda debe terminar antes del cierre", () => {
    const strict = { ...H, overnight: false };
    // Viernes 16:00 + 3 h termina a las 19:00: no cabe, se mueve al sábado a las 9:00 (ventana de 5 h).
    expect(nextAllowedStart(at("2026-12-18", "16:00"), 180, strict)).toBe(at("2026-12-19", "09:00"));
    // Cabe: arranca de inmediato.
    expect(nextAllowedStart(at("2026-12-18", "14:00"), 180, strict)).toBe(at("2026-12-18", "14:00"));
  });

  test("una tanda más larga que toda la jornada arranca a la apertura", () => {
    const strict = { ...H, overnight: false };
    expect(nextAllowedStart(at("2026-12-18", "09:00"), 700, strict)).toBe(at("2026-12-18", "09:00"));
    expect(nextAllowedStart(at("2026-12-18", "10:00"), 700, strict)).toBe(at("2026-12-19", "09:00"));
  });

  test("se guarda y se lee de la configuración", () => {
    const custom = { ...H, overnight: false, days: [null, [480, 1200], null, null, null, null, null] as typeof H.days };
    const loaded = loadWorkHours({ [WORK_HOURS_CONFIG_KEY]: serializeWorkHours(custom) });
    expect(loaded.overnight).toBe(false);
    expect(loaded.days[1]).toEqual([480, 1200]);
    expect(loaded.days[2]).toBeNull();
    expect(loadWorkHours({})).toEqual(H);
    expect(loadWorkHours({ [WORK_HOURS_CONFIG_KEY]: "no es json" })).toEqual(H);
  });
});

describe("tandas", () => {
  test("divide en placas completas y una última incompleta con duración proporcional", () => {
    expect(splitIntoBatches(25, 10, 120)).toEqual([
      { pieces: 10, minutes: 120 },
      { pieces: 10, minutes: 120 },
      { pieces: 5, minutes: 60 },
    ]);
    expect(splitIntoBatches(0, 10, 120)).toEqual([]);
    expect(splitIntoBatches(3, 1, 30)).toHaveLength(3);
  });
});

const batch = (over: Partial<PlanBatch> & Pick<PlanBatch, "id">): PlanBatch => ({
  printerId: 1, jobId: 1, jobPriority: 1, seq: 1, estMinutes: 120, status: "planned", startedAt: null, holdUntil: null, ...over,
});

describe("cronograma", () => {
  test("encadena las tandas de una impresora una tras otra", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1, seq: 1 }), batch({ id: 2, seq: 2 }), batch({ id: 3, seq: 3 })], now, H);
    expect(plan.get(1)).toEqual({ start: now, end: now + 120 * MIN });
    expect(plan.get(2)!.start).toBe(now + 120 * MIN);
    expect(plan.get(3)!.start).toBe(now + 240 * MIN);
  });

  test("respeta lo que ya está imprimiendo", () => {
    const now = at("2026-12-18", "10:00");
    const started = at("2026-12-18", "09:00");
    const plan = computePlan([batch({ id: 1, status: "printing", startedAt: started, estMinutes: 180 }), batch({ id: 2, seq: 2 })], now, H);
    expect(plan.get(2)!.start).toBe(at("2026-12-18", "12:00"));
  });

  test("si la tanda en curso ya pasó su hora estimada, la impresora se considera ocupada hasta ahora", () => {
    const now = at("2026-12-18", "15:00");
    const plan = computePlan([batch({ id: 1, status: "printing", startedAt: at("2026-12-18", "09:00"), estMinutes: 60 }), batch({ id: 2, seq: 2 })], now, H);
    expect(plan.get(2)!.start).toBe(now);
  });

  test("las impresoras son independientes entre sí", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1, printerId: 1 }), batch({ id: 2, printerId: 2 })], now, H);
    expect(plan.get(1)!.start).toBe(now);
    expect(plan.get(2)!.start).toBe(now);
  });

  test("ordena por prioridad de pedido antes que por secuencia", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([
      batch({ id: 1, jobId: 7, jobPriority: 2, seq: 1 }),
      batch({ id: 2, jobId: 8, jobPriority: 1, seq: 1 }),
    ], now, H);
    expect(plan.get(2)!.start).toBe(now);
    expect(plan.get(1)!.start).toBe(now + 120 * MIN);
  });

  test("una tanda que termina de noche empuja la siguiente al siguiente día de trabajo", () => {
    const now = at("2026-12-18", "17:00");
    const plan = computePlan([batch({ id: 1, estMinutes: 600 }), batch({ id: 2, seq: 2, estMinutes: 60 })], now, H);
    expect(plan.get(1)!.start).toBe(now);
    expect(plan.get(1)!.end).toBe(at("2026-12-19", "03:00"));
    // 03:00 del sábado: aún cerrado, la siguiente arranca a las 9:00.
    expect(plan.get(2)!.start).toBe(at("2026-12-19", "09:00"));
  });

  test("'todavía no' retrasa una tanda hasta la hora indicada", () => {
    const now = at("2026-12-18", "10:00");
    const hold = at("2026-12-18", "11:30");
    const plan = computePlan([batch({ id: 1, holdUntil: hold })], now, H);
    expect(plan.get(1)!.start).toBe(hold);
  });

  test("ignora tandas terminadas o fallidas", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1, status: "done" }), batch({ id: 2, status: "failed", seq: 2 }), batch({ id: 3, seq: 3 })], now, H);
    expect(plan.has(1)).toBe(false);
    expect(plan.has(2)).toBe(false);
    expect(plan.get(3)!.start).toBe(now);
  });
});

import { balanceAssignments, plateMinutes } from "../src/lib/production-schedule";

describe("reparto automático entre impresoras", () => {
  const fast = { printerId: 1, piecesPerPlate: 10, minutesPerPlate: 60 };   // 10 piezas/hora
  const slow = { printerId: 2, piecesPerPlate: 5, minutesPerPlate: 60 };    // 5 piezas/hora

  test("la impresora más rápida recibe proporcionalmente más piezas", () => {
    const r = balanceAssignments([{ key: "a", pieces: 30, options: [fast, slow] }]);
    expect(r.get("a")!.get(1)).toBe(20);
    expect(r.get("a")!.get(2)).toBe(10);
  });

  test("siempre reparte exactamente las piezas del pedido", () => {
    for (const pieces of [1, 7, 13, 29, 100]) {
      const r = balanceAssignments([{ key: "a", pieces, options: [fast, slow, { printerId: 3, piecesPerPlate: 4, minutesPerPlate: 50 }] }]);
      expect([...r.get("a")!.values()].reduce((s, n) => s + n, 0)).toBe(pieces);
    }
  });

  test("toma en cuenta lo que cada impresora ya tiene pendiente", () => {
    // La rápida ya está ocupada 5 horas: todo el pedido nuevo debe ir a la lenta.
    const r = balanceAssignments([{ key: "a", pieces: 10, options: [fast, slow] }], { 1: 300, 2: 0 });
    expect(r.get("a")!.get(1)).toBe(0);
    expect(r.get("a")!.get(2)).toBe(10);
  });

  test("varias piezas del mismo pedido se reparten juntas, la fácil rellena huecos", () => {
    const hard = [{ printerId: 1, piecesPerPlate: 4, minutesPerPlate: 240 }, { printerId: 2, piecesPerPlate: 4, minutesPerPlate: 240 }];
    const easy = [{ printerId: 1, piecesPerPlate: 20, minutesPerPlate: 40 }, { printerId: 2, piecesPerPlate: 20, minutesPerPlate: 40 }];
    const r = balanceAssignments([{ key: "dificil", pieces: 12, options: hard }, { key: "facil", pieces: 40, options: easy }]);
    const sum = (k: string) => [...r.get(k)!.values()].reduce((s, n) => s + n, 0);
    expect(sum("dificil")).toBe(12);
    expect(sum("facil")).toBe(40);
    // Quedan parejas: la diferencia de carga entre impresoras es menor que una placa difícil.
    const minutes = (printer: number) => [["dificil", hard], ["facil", easy]].reduce((t, [k, opts]) => {
      const o = (opts as typeof hard).find((x) => x.printerId === printer)!;
      const pieces = r.get(k as string)!.get(printer)!;
      return t + Math.ceil(pieces / o.piecesPerPlate) * o.minutesPerPlate;
    }, 0);
    expect(Math.abs(minutes(1) - minutes(2))).toBeLessThan(240);
  });

  test("una impresora sin piezas por placa para esa pieza no participa", () => {
    const r = balanceAssignments([{ key: "a", pieces: 9, options: [fast, { printerId: 2, piecesPerPlate: 0, minutesPerPlate: 0 }] }]);
    expect(r.get("a")!.get(1)).toBe(9);
    expect(r.get("a")!.has(2)).toBe(false);
  });

  test("la placa incompleta dura proporcionalmente", () => {
    expect(plateMinutes(fast, 10)).toBe(60);
    expect(plateMinutes(fast, 5)).toBe(30);
  });
});

describe("impresora ocupada por ratos", () => {
  const blockAt = (from: string, to: string, printerId = 1) => ({ printerId, start: at("2026-12-18", from), end: at("2026-12-18", to) });

  test("una tanda que no cabe antes del bloque espera a que termine", () => {
    const now = at("2026-12-18", "10:00");
    // Bloque de 11:00 a 13:00; la tanda de 2 h no cabe antes de las 11:00.
    const plan = computePlan([batch({ id: 1 })], now, H, [blockAt("11:00", "13:00")]);
    expect(plan.get(1)!.start).toBe(at("2026-12-18", "13:00"));
  });

  test("una tanda corta sí cabe antes del bloque", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1, estMinutes: 45 }), batch({ id: 2, seq: 2, estMinutes: 120 })], now, H, [blockAt("11:00", "13:00")]);
    expect(plan.get(1)!.start).toBe(now);
    expect(plan.get(2)!.start).toBe(at("2026-12-18", "13:00"));
  });

  test("si la impresora está ocupada ahora, espera al final del bloque", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1 })], now, H, [blockAt("09:30", "10:45")]);
    expect(plan.get(1)!.start).toBe(at("2026-12-18", "10:45"));
  });

  test("los bloques solo afectan a su impresora y los vencidos se ignoran", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1, printerId: 2 }), batch({ id: 2, printerId: 1, seq: 2 })], now, H, [blockAt("10:00", "14:00", 1), blockAt("07:00", "08:00", 2)]);
    expect(plan.get(1)!.start).toBe(now);
    expect(plan.get(2)!.start).toBe(at("2026-12-18", "14:00"));
  });

  test("bloques seguidos se saltan uno tras otro", () => {
    const now = at("2026-12-18", "10:00");
    const plan = computePlan([batch({ id: 1 })], now, H, [blockAt("10:00", "11:00"), blockAt("11:30", "12:00"), blockAt("12:00", "13:00")]);
    expect(plan.get(1)!.start).toBe(at("2026-12-18", "13:00"));
  });
});
