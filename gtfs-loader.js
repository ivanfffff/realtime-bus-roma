import fs from "fs";
import path from "path";
import unzipper from "unzipper";
import { parse } from "csv-parse";

/**
 * Carica e indicizza GTFS statico (routes, trips, shapes)
 */
export async function loadGtfs(zipPathOrUrl) {
  const tmpDir = ".gtfs_tmp";
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);

  let zipPath = zipPathOrUrl;
  if (/^https?:\/\//i.test(zipPathOrUrl)) {
    zipPath = path.join(tmpDir, "rome_gtfs.zip");
    const res = await fetch(zipPathOrUrl);
    if (!res.ok) throw new Error(`Download GTFS fallito: ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(zipPath, buf);
  }

  const files = await listZipEntries(zipPath);
  const needed = ["routes.txt", "trips.txt"];
  for (const n of needed) {
    if (!files.has(n)) throw new Error(`GTFS mancante: ${n}`);
  }

  const routesById = await parseCsvFromZip(zipPath, "routes.txt", row => ({
    route_id: row.route_id,
    route_short_name: row.route_short_name,
    route_long_name: row.route_long_name,
    route_color: row.route_color
  })).then(rows => {
    const m = new Map();
    for (const r of rows) {
      m.set(r.route_id, {
        shortName: r.route_short_name || "",
        longName: r.route_long_name || "",
        color: normalizeColor(r.route_color)
      });
    }
    return m;
  });

  const tripsById = await parseCsvFromZip(zipPath, "trips.txt", row => ({
    trip_id: row.trip_id,
    route_id: row.route_id,
    shape_id: row.shape_id
  })).then(rows => {
    const m = new Map();
    for (const r of rows) {
      m.set(r.trip_id, {
        routeId: r.route_id,
        shapeId: r.shape_id
      });
    }
    return m;
  });

  let shapesById = new Map();
  if (files.has("shapes.txt")) {
    const shapesRows = await parseCsvFromZip(zipPath, "shapes.txt", row => ({
      shape_id: row.shape_id,
      lat: parseFloat(row.shape_pt_lat),
      lon: parseFloat(row.shape_pt_lon),
      seq: parseInt(row.shape_pt_sequence, 10)
    }));
    const map = new Map();
    for (const r of shapesRows) {
      if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
      if (!map.has(r.shape_id)) map.set(r.shape_id, []);
      map.get(r.shape_id).push(r);
    }
    for (const [sid, arr] of map) {
      arr.sort((a, b) => a.seq - b.seq);
      map.set(sid, arr.map(p => [p.lon, p.lat]));
    }
    shapesById = map;
  }

  return { routesById, tripsById, shapesById };
}

function normalizeColor(hex) {
  if (!hex) return null;
  const h = hex.trim().replace("#", "");
  if (/^[0-9a-fA-F]{6}$/.test(h)) return `#${h}`;
  return null;
}

async function listZipEntries(zipPath) {
  const directory = await unzipper.Open.file(zipPath);
  return new Set(directory.files.map(f => f.path));
}

async function parseCsvFromZip(zipPath, entryName, mapRow) {
  const directory = await unzipper.Open.file(zipPath);
  const f = directory.files.find(e => e.path === entryName);
  if (!f) throw new Error(`Entry non trovata: ${entryName}`);

  const rows = [];
  const parser = f.stream().pipe(
    parse({
      bom: true,
      columns: true,
      relax_quotes: true,
      trim: true,
      skip_empty_lines: true
    })
  );

  for await (const row of parser) {
    rows.push(mapRow(row));
  }
  return rows;
}
