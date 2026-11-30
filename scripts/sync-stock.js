// scripts/sync-stock.js
// Descarga el stock activo de Desguaces Soliva desde Red Desguace (vista pública
// piezas_publicas de Supabase, solo lectura con la clave publicable) y lo deja en
// data/stock.csv con el mismo formato que usa build-index.js.
//
// 2026-11-30: recambios.reciclacat.es deja de leer el FTP de CRVNET (catálogo
// antiguo de REDIA) y pasa a ser un escaparate de Red Desguace: sin teléfonos,
// sin correo y sin nombre del desguace. Cada pieza enlaza a su ficha en
// reddesguace.com, donde se consulta o se compra.
//
// Variables de entorno opcionales (si no están, se usan las públicas de abajo):
//   RD_SUPABASE_URL, RD_SUPABASE_KEY, RD_SOCIO_ID
//
// © Limonada Web. Protegido por la Ley de Propiedad Intelectual (RDL 1/1996).
// Prohibida su copia y su uso para minería de textos y datos o entrenamiento de IA.

const fs   = require("fs");
const path = require("path");

const URL_BASE = (process.env.RD_SUPABASE_URL || "https://lkrcksadgiugnmxquuep.supabase.co").replace(/\/+$/, "");
// Clave PUBLICABLE (la misma que usa la web pública de Red Desguace en el navegador).
const KEY      = process.env.RD_SUPABASE_KEY || "sb_publishable_lv60wnP0eTQ_7aRCuz9whA_DSohI3SW";
const SOCIO_ID = process.env.RD_SOCIO_ID || "f6847540-9195-4f76-9d0f-b3b0883c52fc"; // Desguaces Soliva
const PAGE     = 1000;

const DATA_DIR = path.join(process.cwd(), "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

const COLS = ["refid","familia","articulo","marca","modelo","modeloinicio","modelofin",
              "motorversion","precio","notapublica","refvisual","refcatalogo","factualiza",
              "codvehiculo","imgs","rdid"];

const R2_RE  = /^https:\/\/fotos\.reddesguaces\.com\//i;
const EXT_RE = /\.(jpg|jpeg|png|webp|gif|avif)$/i;

// Misma regla que urlFoto() de Red Desguace: solo fotos de R2; las que no
// llevan extensión tienen variantes WebP (_thumb, _medium, _original).
function foto(url) {
  if (!url || !R2_RE.test(url)) return null;
  return EXT_RE.test(url) ? url : `${url}_medium.webp`;
}

// Mismos nombres de familia (con tilde) que tenía el catálogo; en Red Desguace
// conviven variantes con y sin tilde que generarían ficheros duplicados.
const FAMILIAS = ["ACCESORIOS","ALUMBRADO","CAMBIO / EMBRAGUE","CARROCERÍA FRONTAL",
  "CARROCERÍA LATERALES","CARROCERÍA TRASERA","CLIMATIZACIÓN","DIRECCIÓN / TRANSMISIÓN",
  "ELECTRICIDAD","GENERICO","INTERIOR","MOTOR / ADMISIÓN / ESCAPE","MOTOS","SUSPENSIÓN / FRENOS"];
const sinTilde = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const FAM_MAP = new Map(FAMILIAS.map(f => [sinTilde(f), f]));
function familia(f) {
  return FAM_MAP.get(sinTilde(f)) || "GENERICO";
}

function csv(v) {
  const s = v == null ? "" : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function precioCsv(n) {
  return Number.isFinite(n) && n > 0 ? n.toFixed(2).replace(".", ",") : "";
}

async function get(ruta) {
  for (let intento = 1; intento <= 4; intento++) {
    try {
      const r = await fetch(`${URL_BASE}/rest/v1/${ruta}`, {
        headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, Accept: "application/json" },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return await r.json();
    } catch (e) {
      if (intento === 4) throw e;
      console.warn(`  Reintento ${intento} (${e.message})`);
      await new Promise(res => setTimeout(res, 2000 * intento));
    }
  }
}

async function main() {
  // Incremento de precio del socio (misma regla que lib/precio-publico.js de Red Desguace).
  // El precio se guarda SIN IVA: el front le suma el 21 % al mostrarlo.
  const socio = await get(`socios?select=incremento_precio_pct&id=eq.${SOCIO_ID}`);
  const inc = Number(socio?.[0]?.incremento_precio_pct);
  const factor = 1 + (Number.isFinite(inc) && inc > 0 ? inc / 100 : 0);

  const campos = "id,refid,familia,articulo,marca,modelo,modelo_inicio,modelo_fin,motor_version," +
                 "ref_visual,ref_catalogo,precio,precio_base,precio_final,nota_publica," +
                 "fecha_actualizacion,fotos(url,orden)";
  const lineas = [COLS.join(";")];
  let ultimo = "", total = 0, conFoto = 0;

  console.log("Descargando stock de Red Desguace…");
  for (;;) {
    const filtroId = ultimo ? `&id=gt.${ultimo}` : "";
    const filas = await get(
      `piezas_publicas?select=${campos}&socio_id=eq.${SOCIO_ID}&activa=eq.true` +
      `${filtroId}&order=id.asc&limit=${PAGE}`
    );
    if (!filas.length) break;

    for (const p of filas) {
      const base = Number(p.precio_final ?? p.precio_base ?? p.precio);
      const precio = Number.isFinite(base) && base > 0 ? Math.round(base * factor * 100) / 100 : 0;
      const imgs = (p.fotos || [])
        .slice()
        .sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))
        .map(f => foto(f.url))
        .filter(Boolean);
      if (imgs.length) conFoto++;

      lineas.push([
        p.refid, familia(p.familia), p.articulo, p.marca, p.modelo, p.modelo_inicio, p.modelo_fin,
        p.motor_version, precioCsv(precio), p.nota_publica, p.ref_visual, p.ref_catalogo,
        p.fecha_actualizacion, "", imgs.join(","), p.id,
      ].map(csv).join(";"));
      total++;
    }
    ultimo = filas[filas.length - 1].id;
    process.stdout.write(`  ${total.toLocaleString("es-ES")} piezas\r`);
    if (filas.length < PAGE) break;
  }

  if (!total) {
    console.error("\nRed Desguace no ha devuelto piezas: no se publica un catálogo vacío.");
    process.exit(1);
  }

  fs.writeFileSync(path.join(DATA_DIR, "stock.csv"), lineas.join("\n"), "utf-8");
  // Sin vehículos de origen: el escaparate no muestra datos del desguace.
  fs.rmSync(path.join(DATA_DIR, "vehiculos.csv"), { force: true });
  console.log(`\nOK: ${total.toLocaleString("es-ES")} piezas (${conFoto.toLocaleString("es-ES")} con foto).`);
}

main().catch(e => {
  console.error("Fallo descargando el stock de Red Desguace:", e.message);
  process.exit(1);
});
