import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import fetch from "node-fetch";

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json());
app.use(express.static("public"));

const TARGET_METERS = 10;
const DELAY_MS = 10;


function haversineDistance(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const A =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  const C = 2 * Math.atan2(Math.sqrt(A), Math.sqrt(1 - A));
  return R * C;
}

function interpolate(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function densifyLine(coords, targetMeters) {
  const out = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i],
      b = coords[i + 1];
    out.push(a);
    const dist = haversineDistance(a, b);
    if (dist > targetMeters) {
      const steps = Math.ceil(dist / targetMeters);
      for (let s = 1; s < steps; s++) {
        out.push(interpolate(a, b, s / steps));
      }
    }
  }
  out.push(coords[coords.length - 1]);
  return out;
}

app.post("/route", async (req, res) => {
  const { start, end } = req.body; 
  if (!start || !end)
    return res.status(400).json({ error: "start and end required" });

  const OSRM_URL = `https://router.project-osrm.org/route/v1/driving/${start.lon},${start.lat};${end.lon},${end.lat}?overview=full&geometries=geojson`;

  try {
    const response = await fetch(OSRM_URL);
    const data = await response.json();
    if (!data.routes || !data.routes.length) throw new Error("No route found");

    const rawCoords = data.routes[0].geometry.coordinates.map((c) => [
      c[1],
      c[0],
    ]);
    const densified = densifyLine(rawCoords, TARGET_METERS);
    res.json({ coords: densified });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});


wss.on("connection", (ws) => {
  let routePoints = [];
  let idx = 0;

  ws.on("message", async (msg) => {
    try {
      const { start, end } = JSON.parse(msg);
      const OSRM_URL = `https://router.project-osrm.org/route/v1/driving/${start.lon},${start.lat};${end.lon},${end.lat}?overview=full&geometries=geojson`;
      const response = await fetch(OSRM_URL);
      const data = await response.json();
      const rawCoords = data.routes[0].geometry.coordinates.map((c) => [
        c[1],
        c[0],
      ]);
      routePoints = densifyLine(rawCoords, TARGET_METERS);
      ws.send(JSON.stringify({ type: "route", coords: routePoints }));
    } catch (e) {
      ws.send(JSON.stringify({ type: "error", message: e.message }));
    }
  });

  const iv = setInterval(() => {
    if (ws.readyState === ws.OPEN && routePoints.length) {
      ws.send(JSON.stringify({ type: "point", coord: routePoints[idx] }));
      idx = (idx + 1) % routePoints.length;
    }
  }, DELAY_MS);

  ws.on("close", () => clearInterval(iv));
});

const PORT = 3000;
server.listen(PORT, () =>
  console.log(`Server running on http://localhost:${PORT}`)
);
