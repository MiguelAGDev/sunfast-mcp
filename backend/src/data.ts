// Acceso a los datos demo y armado de respuestas públicas.
// REGLA DE SEGURIDAD: toda respuesta se arma campo por campo con una lista permitida.
// Nunca se devuelve un objeto de datos tal cual ni se "borran" campos de él.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Documento {
  nombre: string;
  url: string;
  interno: boolean;
}

interface Viaje {
  folio: string;
  empresa: string;
  estado: string;
  origen: string;
  destino: string;
  equipo: string;
  producto: string;
  fecha_carga: string | null;
  fecha_entrega: string | null;
  unidad: string | null;
  operador: string | null;
  gps_url: string | null;
  factura?: string;
  precio_cliente: number;
  interno: unknown; // datos internos: nunca se leen para responder
  documentos: Documento[];
}

export interface Usuario {
  email: string;
  codigo: string;
  nombre: string;
  empresa: string | null;
  rol: "cliente" | "equipo";
}

export interface CostoProveedor {
  origen: string;
  destino: string;
  equipo: string;
  proveedor: string;
  costo: number;
  fecha: string;
  vigencia_dias: number;
}

interface Datos {
  hoy: string;
  margen: number;
  usuarios: Usuario[];
  viajes: Viaje[];
  costos_proveedor: CostoProveedor[];
}

const rutaDatos = fileURLToPath(new URL("../data/sunfast-demo.json", import.meta.url));
const datos: Datos = JSON.parse(readFileSync(rutaDatos, "utf8"));

/** Fecha "actual" del negocio: siempre la del archivo de datos, nunca el reloj del sistema. */
export const HOY = datos.hoy;

/** Margen del archivo de datos: valor por defecto si no se define MARGEN en el entorno. */
export const MARGEN_DATOS = datos.margen;

/**
 * Tabla de costos de transportistas. CONFIDENCIAL: solo la usa cotizacion.ts para calcular;
 * ninguna herramienta la devuelve ni la lee directamente.
 */
export const COSTOS_PROVEEDOR: readonly CostoProveedor[] = Object.freeze(datos.costos_proveedor);

/** minúsculas, sin acentos, espacios colapsados. */
export function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Busca un usuario por correo y código (código sin distinguir mayúsculas: teclados de celular). */
export function validarCredenciales(email: string, codigo: string): Usuario | null {
  const correo = normalizar(email);
  const usuario = datos.usuarios.find((u) => normalizar(u.email) === correo);
  if (!usuario || usuario.codigo.toUpperCase() !== codigo.trim().toUpperCase()) return null;
  return usuario;
}

/** Quién llama, según el token. Es la ÚNICA fuente de empresa/rol. */
export interface Identidad {
  email: string;
  empresa: string | null;
  rol: "cliente" | "equipo";
}

/**
 * Viajes que esta identidad puede ver.
 * - cliente: solo los de su empresa (igualdad estricta, empresa no vacía).
 * - equipo: todos los viajes (solo campos públicos; nunca costos internos).
 * - cualquier otro caso: ninguno.
 */
function viajesVisibles(quien: Identidad): Viaje[] {
  if (quien.rol === "equipo") return datos.viajes;
  if (quien.rol === "cliente" && typeof quien.empresa === "string" && quien.empresa !== "") {
    return datos.viajes.filter((v) => v.empresa === quien.empresa);
  }
  return [];
}

/** Vista pública de un viaje: lista permitida, campo por campo. */
export interface ViajePublico {
  folio: string;
  estado: string;
  origen: string;
  destino: string;
  equipo: string;
  producto: string;
  fecha_carga: string | null;
  fecha_entrega: string | null;
  unidad: string | null;
  operador: string | null;
  gps_url: string | null;
  factura: string | null;
  precio_cliente: number;
  documentos: { nombre: string; url: string }[];
}

function aPublico(v: Viaje): ViajePublico {
  return {
    folio: v.folio,
    estado: v.estado,
    origen: v.origen,
    destino: v.destino,
    equipo: v.equipo,
    producto: v.producto,
    fecha_carga: v.fecha_carga,
    fecha_entrega: v.fecha_entrega,
    unidad: v.unidad,
    operador: v.operador,
    gps_url: v.gps_url,
    factura: v.factura ?? null,
    precio_cliente: v.precio_cliente,
    documentos: v.documentos
      .filter((d) => d.interno === false)
      .map((d) => ({ nombre: d.nombre, url: d.url })),
  };
}

/** Viajes públicos de quien llama, opcionalmente filtrados por estado (sin acentos/mayúsculas). */
export function cargasDe(quien: Identidad, estado?: string): ViajePublico[] {
  const filtro = estado ? normalizar(estado) : null;
  return viajesVisibles(quien)
    .filter((v) => filtro === null || normalizar(v.estado) === filtro)
    .map(aPublico);
}

/**
 * Una carga por folio, SOLO entre las visibles para quien llama.
 * Un folio de otra empresa y uno inexistente siguen exactamente el mismo camino: no están en la lista → null.
 * Acepta "20418", "#20418" o "folio 20418" (toma el primer número).
 */
export function cargaDe(quien: Identidad, folio: string): ViajePublico | null {
  const numero = folio.match(/\d+/)?.[0];
  if (!numero) return null;
  const viaje = viajesVisibles(quien).find((v) => v.folio === numero);
  return viaje ? aPublico(viaje) : null;
}

/** Ciudades con nombre oficial ("Hermosillo, Son."): para normalizar lo que escribe el usuario. */
export const CIUDADES: readonly string[] = [
  ...new Set([...datos.viajes, ...datos.costos_proveedor].flatMap((x) => [x.origen, x.destino])),
];

/** Estados existentes (para la descripción de la herramienta). */
export const ESTADOS = [...new Set(datos.viajes.map((v) => v.estado))];
