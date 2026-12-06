// Pruebas de la regla de cotización (función pura, sin servidor).
// Uso: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { cotizar, cotizarRuta } from "../src/cotizacion.js";
import { COSTOS_PROVEEDOR, HOY, type CostoProveedor } from "../src/data.js";

const BASE = { hoy: HOY, margen: 0.12 };
const precio = (o: string, d: string, e: string, opc = BASE, costos = COSTOS_PROVEEDOR) => {
  const r = cotizar(costos, opc, o, d, e);
  return r.tipo === "precio" ? r.precio : r.tipo;
};

// ---------- casos oficiales ----------

test("Guadalajara → Ensenada, Seco = 75,000 con nombres oficiales", () => {
  assert.deepEqual(cotizar(COSTOS_PROVEEDOR, BASE, "Guadalajara", "Ensenada", "Seco"), {
    tipo: "precio", origen: "Guadalajara, Jal.", destino: "Ensenada, B.C.", equipo: "Seco", precio: 75000,
  });
});

test("Hermosillo → Tijuana, Refrigerado = 50,000", () => {
  assert.equal(precio("Hermosillo", "Tijuana", "Refrigerado"), 50000);
});

test("Culiacán → Ensenada, Seco: solo 2 costos → sin precio automático", () => {
  assert.equal(precio("Culiacán", "Ensenada", "Seco"), "sin_precio");
});

// ---------- trampas ----------

test("trampa: de cada transportista cuenta solo su precio más reciente (75,000, no 71,970)", () => {
  // Sin deduplicar entraría el 60,000 viejo de Alfa: (60k+64k+66k)/3/0.88 = 71,970.
  assert.notEqual(precio("Guadalajara", "Ensenada", "Seco"), 71970);
});

test("trampa: un precio vencido no entra (Épsilon 55,000 del 2026-09-10)", () => {
  // Si Épsilon siguiera vigente el resultado bajaría; con hoy = fecha del precio sí entra.
  const conEpsilonVigente = precio("Guadalajara", "Ensenada", "Seco", { hoy: "2026-09-10", margen: 0.12 });
  assert.notEqual(conEpsilonVigente, 75000);
  assert.equal(precio("Guadalajara", "Ensenada", "Seco"), 75000);
});

test("trampa: el equipo debe coincidir (Delta Seco 30,000 no entra en Refrigerado)", () => {
  assert.equal(precio("Hermosillo", "Tijuana", "Refrigerado"), 50000); // con Delta saldría 43,940
  assert.equal(precio("Hermosillo", "Tijuana", "Seco"), "sin_precio"); // solo 1 precio Seco
});

// ---------- vigencia y orden de reglas (datos inventados) ----------

const c = (proveedor: string, costo: number, fecha: string, vigencia_dias = 10): CostoProveedor => ({
  origen: "A, X.", destino: "B, Y.", equipo: "Seco", proveedor, costo, fecha, vigencia_dias,
});

test("vigencia: el día límite cuenta; el día siguiente ya no", () => {
  const costos = [c("P1", 100, "2026-01-01"), c("P2", 100, "2026-01-01"), c("P3", 100, "2026-01-01")];
  assert.equal(precio("A", "B", "Seco", { hoy: "2026-01-11", margen: 0 }, costos), 100);
  assert.equal(precio("A", "B", "Seco", { hoy: "2026-01-12", margen: 0 }, costos), "sin_precio");
});

test("orden: si el precio más reciente de un transportista venció, uno anterior suyo no lo reemplaza", () => {
  const costos = [
    c("P1", 100, "2026-01-01", 365), // anterior, aún vigente
    c("P1", 200, "2026-01-05", 1), // más reciente, vencido
    c("P2", 100, "2026-01-05", 365),
    c("P3", 100, "2026-01-05", 365),
  ];
  assert.equal(precio("A", "B", "Seco", { hoy: "2026-02-01", margen: 0 }, costos), "sin_precio");
});

test("usa los 3 más bajos y redondea hacia arriba", () => {
  const costos = [c("P1", 100, "2026-01-01"), c("P2", 101, "2026-01-01"), c("P3", 101, "2026-01-01"), c("P4", 50000, "2026-01-01")];
  // (100+101+101)/3 = 100.67 → 101
  assert.equal(precio("A", "B", "Seco", { hoy: "2026-01-02", margen: 0 }, costos), 101);
});

// ---------- margen como parámetro ----------

test("margen es parámetro: 0.20 da otro precio (82,500)", () => {
  assert.equal(precio("Guadalajara", "Ensenada", "Seco", { hoy: HOY, margen: 0.2 }), 82500);
  assert.equal(cotizarRuta("Guadalajara", "Ensenada", "Seco", 0.12).tipo, "precio");
});

// ---------- entradas flexibles ----------

test("ciudades: con o sin estado, mayúsculas y acentos", () => {
  for (const [o, d] of [
    ["guadalajara", "ensenada"],
    ["GUADALAJARA, Jal.", "Ensenada, B.C."],
    ["Guadalajara Jal", "  ensenada  "],
  ]) {
    assert.equal(precio(o, d, "Seco"), 75000, `${o} → ${d}`);
  }
  assert.equal(precio("culiacan", "ensenada", "seco"), "sin_precio");
});

test("equipo: sinónimos aceptados", () => {
  for (const e of ["seco", "SECO", "caja seca", "Dry Van"]) assert.equal(precio("Guadalajara", "Ensenada", e), 75000, e);
  for (const e of ["REFRIGERADO", "refri", "Reefer", "caja refrigerada", "thermo"]) {
    assert.equal(precio("Hermosillo", "Tijuana", e), 50000, e);
  }
});

test("equipo desconocido → equipo_desconocido; ruta inexistente → sin_precio", () => {
  assert.equal(precio("Guadalajara", "Ensenada", "plataforma"), "equipo_desconocido");
  assert.equal(precio("Monterrey", "Ensenada", "Seco"), "sin_precio");
  assert.equal(precio("", "", "Seco"), "sin_precio");
  assert.equal(precio("Ensenada", "Guadalajara", "Seco"), "sin_precio"); // la ruta tiene sentido
});
