// Regla de cotización de Sunfast (punto 3).
//   precio = promedio(3 costos más bajos) ÷ (1 − margen), redondeado hacia arriba.
// Reglas, en este orden:
//   1. Mismo origen, destino y equipo.
//   2. De cada proveedor cuenta SOLO su costo más reciente.
//   3. Ese costo debe estar vigente: hoy <= fecha + vigencia_dias (el día límite cuenta).
//   4. Con menos de 3 costos no hay precio automático (lo cotiza un ejecutivo).
// SEGURIDAD: el resultado nunca incluye costos, proveedores, cuántos hubo ni el margen.
import { COSTOS_PROVEEDOR, HOY, normalizar, type CostoProveedor } from "./data.js";

export type Equipo = "Seco" | "Refrigerado";

/** Sinónimos aceptados (ya normalizados: minúsculas y sin acentos). */
const SINONIMOS_EQUIPO: Record<string, Equipo> = {
  seco: "Seco",
  "caja seca": "Seco",
  "dry van": "Seco",
  refrigerado: "Refrigerado",
  refri: "Refrigerado",
  reefer: "Refrigerado",
  "caja refrigerada": "Refrigerado",
  thermo: "Refrigerado",
};

export const EQUIPOS: Equipo[] = ["Seco", "Refrigerado"];

export type Cotizacion =
  | { tipo: "precio"; origen: string; destino: string; equipo: Equipo; precio: number }
  | { tipo: "sin_precio" }
  | { tipo: "equipo_desconocido" };

/** "Guadalajara, Jal." → "guadalajara" (solo la ciudad, antes de la coma, sin puntuación). */
export function claveCiudad(texto: string): string {
  return normalizar(texto.split(",")[0]).replace(/[^a-z ]/g, "").trim();
}

/** El texto del usuario coincide con la ciudad oficial ("guadalajara", "Guadalajara Jal", "GUADALAJARA, Jal."). */
export function mismaCiudad(entrada: string, oficial: string): boolean {
  const buscada = claveCiudad(entrada);
  const clave = claveCiudad(oficial);
  return clave !== "" && (buscada === clave || buscada.startsWith(clave + " "));
}

export function equipoDe(texto: string): Equipo | null {
  return SINONIMOS_EQUIPO[normalizar(texto)] ?? null;
}

const DIA_MS = 24 * 60 * 60 * 1000;
/** Fecha "AAAA-MM-DD" en milisegundos UTC (sin zona horaria local). */
const diaUtc = (fecha: string) => Date.parse(`${fecha}T00:00:00Z`);

/**
 * Función pura: no lee archivos ni el reloj. `hoy` y `margen` llegan como parámetros.
 */
export function cotizar(
  costos: readonly CostoProveedor[],
  { hoy, margen }: { hoy: string; margen: number },
  origen: string,
  destino: string,
  equipo: string,
): Cotizacion {
  const eq = equipoDe(equipo);
  if (!eq) return { tipo: "equipo_desconocido" };

  // 1. Misma ruta y equipo.
  const ruta = costos.filter(
    (c) => c.equipo === eq && mismaCiudad(origen, c.origen) && mismaCiudad(destino, c.destino),
  );

  // 2. El más reciente de cada proveedor.
  const recientes = new Map<string, CostoProveedor>();
  for (const c of ruta) {
    const clave = normalizar(c.proveedor);
    const previo = recientes.get(clave);
    if (!previo || diaUtc(c.fecha) > diaUtc(previo.fecha)) recientes.set(clave, c);
  }

  // 3. Solo los vigentes.
  const hoyMs = diaUtc(hoy);
  const vigentes = [...recientes.values()].filter((c) => hoyMs <= diaUtc(c.fecha) + c.vigencia_dias * DIA_MS);

  // 4. Mínimo 3.
  if (vigentes.length < 3) return { tipo: "sin_precio" };

  const tresMasBajos = vigentes.map((c) => c.costo).sort((a, b) => a - b).slice(0, 3);
  const promedio = (tresMasBajos[0] + tresMasBajos[1] + tresMasBajos[2]) / 3;
  // Redondeo a 6 decimales antes del techo: evita que 75000.00000000001 (error de punto flotante) suba a 75001,
  // sin perder fracciones reales de centavo.
  const precio = Math.ceil(Math.round((promedio / (1 - margen)) * 1e6) / 1e6);

  return { tipo: "precio", origen: vigentes[0].origen, destino: vigentes[0].destino, equipo: eq, precio };
}

/** Cotiza con los datos de Sunfast (fecha "hoy" del archivo). El margen lo decide el servidor, nunca el cliente. */
export function cotizarRuta(origen: string, destino: string, equipo: string, margen: number): Cotizacion {
  return cotizar(COSTOS_PROVEEDOR, { hoy: HOY, margen }, origen, destino, equipo);
}
