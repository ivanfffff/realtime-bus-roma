import "dotenv/config";
import express from "express";
import fetch from "node-fetch";
import * as gtfsrt from "gtfs-realtime-bindings";
import { loadGtfs } from "./gtfs-loader.js";

const app = express();
const PORT = process.env.PORT || 3000;

const ROME_VEHICLE_POS_URL = process.env.ROME_VEHICLE_POS_URL;
const ROME_TRIP_UPDATES_URL = process.env.ROME_TRIP_UPDATES_URL;
const ROME_GTFS_STATIC = process.env.ROME_GTFS_STATIC;
const COTRAL_VEHICLE_POS_URL = process.env.COTRAL_VEHICLE_POS_URL || "";

let gtfsStatic = { routesById: new Map(), tripsById: new Map(), shapesById: new Map() };
let lastTripDelayMap = new Map();

function classifyDelay(seconds) {
  if (seconds == null) return { label: "n/d", cls: "nd" };
  if (seconds <= -60) return { label: "in anticipo", cls: "early" };
  if (seconds <= 60) return { label: "puntuale", cls: "on" };
  if (seconds <= 180) return { label: "+1–3 min", cls: "slight" };
  if (seconds <= 600) return { label: "+3–10 min", cls: "med" };
  return { label: ">10 min", cls: "late" };
}

function getDelayForTrip(tripId) {
  return lastTripDelayMap.get(tripId) ?? null;
}

async function fetchProto(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Fetch failed ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  return gtfsrt.transit_realtime.FeedMessage.decode(buf);
}

async function refreshTripUpdates() {
  const feed = await fetchProto(ROME_TRIP_UPDATES_URL);
  const m = new Map();
  for (const ent of feed.entity) {
    const tu = ent.tripUpdate;
    if (!tu) continue;
    const tid = tu.trip?.tripId;
    if (!tid) continue;
    let delay = null;
    for (const stu of tu.stopTimeUpdate || []) {
      const d = stu.arrival?.delay ?? stu.departure?.delay ?? null;
      if (typeof d === "number") { delay = d; break; }
    }
    if (delay != null) m.set(tid, delay);
  }
  lastTripDelayMap = m;
}

(async () => {
  if (ROME_GTFS_STATIC) {
    gtfsStatic = await loadGtfs(ROME_GTFS_STATIC);
  }
  if (ROME_TRIP_UPDATES_URL) {
    await refreshTripUpdates();
    setInterval(refreshTripUpdates, 15000);
  }
})();

app.get("/api/rome/vehicles", async (req, res) => {
  try {
    const { routeId, routeShort } = req.query;
    const feed = await fetchProto(ROME_VEHICLE_POS_URL);
    const features = [];

    for (const ent of feed.entity) {
      const vp = ent.vehicle;
      if (!vp?.position) continue;
      const lat = vp.position.latitude;
      const lon = vp.position.longitude;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const tripId = vp.trip?.tripId || null;
      const routeIdFeed = vp.trip?.routeId || null;
      const routeInfo = routeIdFeed && gtfsStatic.routesById.get(routeIdFeed)
        ? gtfsStatic.routesById.get(routeIdFeed)
        : null;

      if (routeId && routeIdFeed !== routeId) continue;
      if (routeShort && routeInfo?.shortName && routeInfo.shortName !== routeShort) continue;

      let shapeId = null;
      if (tripId && gtfsStatic.tripsById.has(tripId)) {
        shapeId = gtfsStatic.tripsById.get(tripId).shapeId || null;
      }

      const delaySec = tripId ? getDelayForTrip(tripId) : null;
      const delayClass = classifyDelay(delaySec);

      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          id: ent.id || vp.vehicle?.id || null,
          routeId: routeIdFeed,
          routeShortName: routeInfo?.shortName || null,
          routeLongName: routeInfo?.longName || null,
          routeColor: routeInfo?.color || null,
          tripId,
          shapeId,
          speedKmh: vp.position.speed ? Math.round(vp.position.speed * 3.6) : null,
          bearing: vp.position.bearing ?? null,
          delaySeconds: delaySec,
          delayLabel: delayClass.label,
          delayClass: delayClass.cls
        }
      });
    }

    res.json({ type: "FeatureCollection", features });
  } catch (err) {
    res.status(502).json({ error: String(err) });
  }
});

app.get("/api/rome/routes", async (_req, res) => {
  try {
    const feed = await fetchProto(ROME_VEHICLE_POS_URL);
    const acc = new Map();
    for (const ent of feed.entity) {
      const vp = ent.vehicle;
      if (!vp?.position) continue;
      const routeId = vp.trip?.routeId || null;
      let shortName = null, longName = null, color = null;
      if (routeId && gtfsStatic.routesById.has(routeId)) {
        const r = gtfsStatic.routesById.get(routeId);
        shortName = r.shortName; longName = r.longName; color = r.color;
      }
      const key = routeId || shortName || "unknown";
      if (!acc.has(key)) acc.set(key, { routeId, shortName, longName, color, count: 0 });
      acc.get(key).count++;
    }
    res.json(Array.from(acc.values()));
  } catch (err) {
    res.status(502).json({ error: String(err) });
  }
});

app.get("/api/rome/shape/:shapeId", (req, res) => {
  const sid = req.params.shapeId;
  const coords = gtfsStatic.shapesById.get(sid);
  if (!coords) return res.status(404).json({ error: "shape_id non trovato" });
  res.json({ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: { shapeId: sid } });
});

app.use(express.static("public"));

app.listen(PORT, () => console.log(`Server avviato su http://localhost:${PORT}`));