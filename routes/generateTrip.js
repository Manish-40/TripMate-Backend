// Trip generator: one overview call + one places call (max 10 places), both in parallel.
import express from "express";
import { askAI, explain } from "./ai.js";

const CATS = ["sight", "food", "nature", "adventure", "relax", "culture"];
const MODES = ["train", "flight", "bus"];
const STOPS = { relaxed: 3, balanced: 4, packed: 5 };
const MAX_PLACES = 10;

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const coord = (v) => (v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const fail = (status, message) => Object.assign(new Error(message), { status });
const short = (s) => String(s || "").split(",")[0].trim().toLowerCase();

// Safety limit for one AI call. (The friendly "finding amazing places" message appears after 5 s in the app.)
export const limitMs = () => 12000;

function km(a, b) {
  if (![a?.latitude, a?.longitude, b?.latitude, b?.longitude].every((v) => v !== null && Number.isFinite(Number(v)))) return 0;
  const r = Math.PI / 180;
  const x =
    Math.sin(((b.latitude - a.latitude) * r) / 2) ** 2 +
    Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((b.longitude - a.longitude) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
}

// Spreads places over the days. With more days than places, some days get 1 place and the rest stay free.
function spread(days, total) {
  const counts = Array(days).fill(0);
  if (days >= total) {
    for (let i = 0; i < total; i++) counts[Math.floor((i * days) / total)] = 1;
  } else {
    for (let d = 0; d < days; d++) counts[d] = Math.floor(total / days) + (d < total % days ? 1 : 0);
  }
  return counts;
}

// Train, flight and bus with prices. Missing numbers are estimated from the distance.
function transportOptions(info, distance) {
  const raw = Array.isArray(info?.transport) ? info.transport : [];
  const guess = {
    train: [(distance * 1.25) / 70 + 2, 400 + distance * 0.9],
    flight: [distance / 700 + 3, 2000 + distance * 2.2],
    bus: [(distance * 1.3) / 45 + 1, 300 + distance * 1.1],
  };
  const list = MODES.map((mode) => {
    const given = raw.find((x) => String(x?.mode || "").toLowerCase().includes(mode));
    let available = given ? given.available !== false : false;
    let hours = num(given?.hours);
    let cost = num(given?.costPerPerson);
    let estimated = false;
    if (available && distance > 0 && (hours <= 0 || cost <= 0)) {
      if (hours <= 0) hours = guess[mode][0];
      if (cost <= 0) cost = guess[mode][1];
      estimated = true;
    }
    return { mode, available, hours: Math.round(hours * 10) / 10, costPerPerson: Math.round(cost), note: String(given?.note || "").slice(0, 100), estimated };
  });
  if (!list.some((t) => t.available) && distance > 0) {
    const f = list.find((t) => t.mode === "flight");
    Object.assign(f, { available: true, hours: guess.flight[0], costPerPerson: Math.round(guess.flight[1]), estimated: true });
  }
  return list;
}

export async function buildTrip(input) {
  const from = String(input.from || "").trim().slice(0, 80);
  const dest = String(input.dest || "").trim().slice(0, 80);
  if (!from || !dest) throw fail(400, "Enter a starting city and a destination.");
  if (short(from) === short(dest)) throw fail(400, "The starting city and the destination are the same. Choose a different destination.");

  const days = clamp(Math.round(num(input.days, 3)), 1, 30);
  const travelers = clamp(Math.round(num(input.travelers, 1)), 1, 20);
  const budget = Math.max(0, num(input.budget));
  const pace = STOPS[input.pace] ? input.pace : "balanced";
  const interests = (Array.isArray(input.interests) ? input.interests : []).filter((i) => CATS.includes(i));
  const total = Math.min(MAX_PLACES, days * STOPS[pace]);
  const ms = limitMs(days);
  const facts = `${days}-day trip from ${from} to ${dest} for ${travelers} traveler(s), total budget INR ${budget}`;
  const place = `{"city":"","state":"","country":"","latitude":0,"longitude":0}`;

  const overview = `You are a travel planner. Trip: ${facts}.
Return ONLY JSON: {"origin":${place},"destinationDetails":${place},"transport":[{"mode":"train","available":true,"hours":0,"costPerPerson":0,"note":""},{"mode":"flight","available":true,"hours":0,"costPerPerson":0,"note":""},{"mode":"bus","available":true,"hours":0,"costPerPerson":0,"note":""}],"hotels":[{"name":"","area":"","pricePerNight":0,"rating":0,"latitude":0,"longitude":0}],"foodPerPersonPerDay":0,"localTransportPerPersonPerDay":0,"tips":[""]}
Rules: all money in INR (convert from other currencies). transport: one-way economy price per person from ${from} to ${dest}; set available false when that mode is not practical (for example no train across an ocean). Exactly 3 real hotels (budget, mid-range, comfortable), price per room per night, real coordinates. If ${dest} is a country or region, use its best main city for destinationDetails and hotels. Real coordinates for both places. Max 3 short tips.`;

  const pool = total + 4; // ask for a few extra, in case some are removed
  const placesPrompt = `You are a travel planner. Pick the ${pool} best tourist places INSIDE ${dest} for a ${facts}. Interests: ${interests.join(", ") || "any"}.
Return ONLY JSON: {"places":[{"name":"","wiki":"","category":"sight|food|nature|adventure|relax|culture","duration":60,"cost":0,"latitude":0,"longitude":0,"note":""}]}
Rules: exactly ${pool} real places. Every place must be located in ${dest} (the destination). NEVER include any place in ${from}, because the traveler is only starting there. Famous ones first, ordered so nearby places are next to each other. "wiki" is the exact English Wikipedia article title of the place. cost in INR per person (0 if free), duration in minutes, note under 8 words, real coordinates. If ${dest} is a country or region, choose places in its best cities in a sensible travel order.`;

  const [overviewResult, placesResult] = await Promise.allSettled([askAI(overview, ms), askAI(placesPrompt, ms)]);
  if (overviewResult.status === "rejected") throw explain(overviewResult.reason);
  if (placesResult.status === "rejected") throw explain(placesResult.reason);

  const info = overviewResult.value;

  const cityInfo = (c, fallback) => ({
    city: String(c?.city || fallback),
    state: String(c?.state || ""),
    country: String(c?.country || ""),
    latitude: coord(c?.latitude),
    longitude: coord(c?.longitude),
  });
  const origin = cityInfo(info?.origin, from);
  const destinationDetails = cityInfo(info?.destinationDetails, dest);
  const distanceKm = Math.round(km(origin, destinationDetails));

  // A place counts as "in the starting city" when it is within 100 km of it (only checked for far trips).
  const hasPos = (p) => p.latitude !== null && p.longitude !== null && origin.latitude !== null && origin.longitude !== null;
  const inStartCity = (p) => distanceKm > 300 && hasPos(p) && km(origin, p) < 100;

  const seen = new Set();
  const clean = (Array.isArray(placesResult.value?.places) ? placesResult.value.places : [])
    .map((p) => ({
      name: String(p?.name || "").trim(),
      wiki: String(p?.wiki || "").trim().slice(0, 120),
      category: CATS.includes(p?.category) ? p.category : "sight",
      dur: clamp(Math.round(num(p?.duration, 60)), 15, 480),
      cost: Math.max(0, num(p?.cost)),
      latitude: coord(p?.latitude),
      longitude: coord(p?.longitude),
      note: String(p?.note || "").slice(0, 80),
    }))
    .filter((p) => {
      const key = p.name.toLowerCase();
      if (!p.name || seen.has(key) || inStartCity(p)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, total);

  if (!clean.length) throw fail(502, "The AI did not return any places. Please try again.");

  let at = 0;
  const itinerary = spread(days, clean.length).map((n) =>
    clean.slice(at, (at += n)).map((p, i) => ({ ...p, start: 540 + i * 150 }))
  );

  const transport = transportOptions(info, distanceKm);
  const cheapest = transport.filter((t) => t.available).sort((a, b) => a.costPerPerson - b.costPerPerson)[0];

  return {
    from,
    dest,
    title: `${days}-day trip to ${dest}`,
    startDate: String(input.startDate || ""),
    travelers,
    budget,
    pace,
    interests,
    origin,
    destinationDetails,
    distanceKm,
    transport,
    mode: cheapest?.mode || "flight",
    hotels: (Array.isArray(info?.hotels) ? info.hotels : []).slice(0, 3).map((h) => ({
      name: String(h?.name || "Hotel"),
      area: String(h?.area || ""),
      pricePerNight: Math.max(0, num(h?.pricePerNight)),
      rating: clamp(num(h?.rating), 0, 5),
      latitude: coord(h?.latitude),
      longitude: coord(h?.longitude),
    })),
    hotelIndex: 0,
    foodPerPersonPerDay: Math.max(0, num(info?.foodPerPersonPerDay)),
    localTransportPerPersonPerDay: Math.max(0, num(info?.localTransportPerPersonPerDay)),
    tips: (Array.isArray(info?.tips) ? info.tips : []).slice(0, 3).map(String),
    days: itinerary,
    warning: "",
  };
}

const router = express.Router();

router.post("/generate", async (req, res) => {
  try {
    res.json({ trip: await buildTrip(req.body || {}) });
  } catch (e) {
    res.status(e.status || 500).json({ message: e.message || "Trip generation failed." });
  }
});

export default router;