
import { GoogleGenAI } from "@google/genai";
import { searchLocations } from "./geocoding.js";

const OVERPASS_SERVERS = [
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.nchc.org.tw/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
];

// Calculate distance between two coordinates.
const distanceInKm = (lat1, lon1, lat2, lon2) => {
    const toRad = (value) => (value * Math.PI) / 180;

    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);

    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) ** 2;

    return 6371 * 2 * Math.atan2(
        Math.sqrt(a),
        Math.sqrt(1 - a)
    );
};

// Delay helper.
const wait = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms));


// Send query to Overpass servers with error handling.
const getOverpassData = async (query) => {
    for (let i = 0; i < OVERPASS_SERVERS.length; i++) {
        const server = OVERPASS_SERVERS[i];

        try {
            console.log("Trying Overpass:", server);

            const response = await fetch(server, {
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "User-Agent":
                        "TripMateTravelPlanner/1.0 (Node.js backend)",
                    Accept: "application/json",
                },
                body: new URLSearchParams({
                    data: query,
                }),
                signal: AbortSignal.timeout(60000),
            });

            const responseText = await response.text();

            if (!response.ok) {
                throw new Error(
                    `Overpass HTTP ${response.status}: ${responseText.slice(0, 200)}`
                );
            }

            const contentType =
                response.headers.get("content-type") || "";

            if (
                !contentType.includes("json") &&
                !responseText.trim().startsWith("{")
            ) {
                throw new Error(
                    `Server returned HTML/XML instead of JSON: ${server}`
                );
            }

            const data = JSON.parse(responseText);

            if (data.remark) {
                console.log("Overpass remark:", data.remark);
            }

            const count = data.elements?.length || 0;

            console.log("Elements received:", count);

            if (count > 0) {
                return data;
            }

            console.log("No results from this server.");

        } catch (error) {
            console.error(
                "Overpass error:",
                error.message
            );
        }

        // Exponential backoff: 1.5s, 3s, 6s.
        if (i < OVERPASS_SERVERS.length - 1) {
            const delay = 1500 * (2 ** i);

            console.log(`Waiting ${delay}ms before next server...`);

            await wait(delay);
        }
    }

    console.log("All Overpass servers failed.");

    return null;
};


// Remove duplicate elements.
const uniqueById = (items) => {
    return [
        ...new Map(
            items.map((item) => [item.id, item])
        ).values(),
    ];
};


// Format OSM elements.
const formatElements = (elements, type) => {
    const results = [];

    for (const item of elements || []) {
        const tags = item.tags || {};

        const latitude = item.lat ?? item.center?.lat;
        const longitude = item.lon ?? item.center?.lon;

        const name = tags.name || tags["name:en"];

        if (!name || latitude == null || longitude == null) {
            continue;
        }

        let category = "attraction";

        if (type === "hotel") {
            category = tags.tourism || "hotel";
        } else if (type === "station") {
            category = "railway_station";
        } else {
            category =
                tags.tourism ||
                tags.historic ||
                tags.leisure ||
                tags.natural ||
                "attraction";
        }

        results.push({
            id: `${item.type}-${item.id}`,
            name,
            latitude: Number(latitude),
            longitude: Number(longitude),
            category,
            address: [
                tags["addr:street"],
                tags["addr:city"],
                tags["addr:state"],
            ]
                .filter(Boolean)
                .join(", "),
            source: "OpenStreetMap",
        });
    }

    return uniqueById(results);
};


// Gemini fallback: suggest attraction names.
const getAIAttractionSuggestions = async (latitude, longitude) => {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
        throw new Error(
            "GEMINI_API_KEY is missing. Add it to your backend .env file."
        );
    }

    const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
    });

    const prompt = `
You are a travel expert.

Suggest 15 popular tourist attractions near these coordinates:

Latitude: ${latitude}
Longitude: ${longitude}

Rules:
1. Suggest real tourist attractions only.
2. Prefer attractions within approximately 30 km.
3. Include museums, historical places, temples, parks,
   monuments, lakes and popular sightseeing locations.
4. Do not suggest hotels, restaurants or railway stations.
5. Do not invent places.
6. Return JSON only.

Required JSON format:
{
  "attractions": [
    {
      "name": "Attraction name",
      "category": "historical place"
    }
  ]
}
`;

    const response = await ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
        contents: prompt,
        config: {
            responseMimeType: "application/json",
            temperature: 0.2,
        },
    });

    if (!response.text) {
        throw new Error("Gemini did not return attraction suggestions.");
    }

    let result;

    try {
        result = JSON.parse(response.text);
    } catch {
        throw new Error("Gemini returned invalid attraction JSON.");
    }

    return Array.isArray(result.attractions)
        ? result.attractions
        : [];
};


// Verify AI-suggested attractions using Photon.
const getVerifiedAIAttractions = async (latitude, longitude) => {
    console.log("Using Gemini attraction fallback...");

    const suggestions = await getAIAttractionSuggestions(
        latitude,
        longitude
    );

    console.log(
        "AI suggested attractions:",
        suggestions.length
    );

    const verifiedPlaces = [];

    for (const suggestion of suggestions) {
        const name = suggestion.name?.trim();

        if (!name) continue;

        try {
            console.log("Checking attraction with Photon:", name);

            const locations = await searchLocations(name);

            if (!Array.isArray(locations) || locations.length === 0) {
                console.log("Photon could not find:", name);
                continue;
            }

            // Select the closest geocoding result.
            const nearbyResults = locations
                .filter(
                    (location) =>
                        Number.isFinite(Number(location.latitude)) &&
                        Number.isFinite(Number(location.longitude))
                )
                .map((location) => ({
                    ...location,
                    distanceKm: distanceInKm(
                        latitude,
                        longitude,
                        Number(location.latitude),
                        Number(location.longitude)
                    ),
                }))
                .filter((location) => location.distanceKm <= 50)
                .sort((a, b) => a.distanceKm - b.distanceKm);

            if (nearbyResults.length === 0) {
                console.log(
                    "No nearby coordinates found for:",
                    name
                );
                continue;
            }

            const location = nearbyResults[0];

            verifiedPlaces.push({
                id: `photon-${verifiedPlaces.length + 1}`,
                name: location.name || name,
                latitude: Number(location.latitude),
                longitude: Number(location.longitude),
                category: suggestion.category || "attraction",
                address: location.label || "",
                source: "AI suggestion + Photon geocoding",
            });

            console.log("Verified attraction:", name);

        } catch (error) {
            console.error(
                `Could not verify ${name}:`,
                error.message
            );
        }

        // Avoid sending too many requests to Photon at once.
        await wait(300);
    }

    return uniqueById(verifiedPlaces);
};


// Main places search.
export const findPlaces = async (latitude, longitude) => {
    const lat = Number(latitude);
    const lon = Number(longitude);

    if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
    ) {
        throw new Error("Invalid destination coordinates.");
    }

    console.log("Searching places around:", lat, lon);

    const query = `
    [out:json][timeout:50];

    (
      node(around:25000,${lat},${lon})["tourism"~"attraction|museum|viewpoint|zoo|theme_park|gallery|aquarium"];
      way(around:25000,${lat},${lon})["tourism"~"attraction|museum|viewpoint|zoo|theme_park|gallery|aquarium"];
      relation(around:25000,${lat},${lon})["tourism"~"attraction|museum|viewpoint|zoo|theme_park|gallery|aquarium"];

      node(around:25000,${lat},${lon})["historic"];
      way(around:25000,${lat},${lon})["historic"];
      relation(around:25000,${lat},${lon})["historic"];

      node(around:25000,${lat},${lon})["leisure"="park"];
      way(around:25000,${lat},${lon})["leisure"="park"];

      node(around:25000,${lat},${lon})["natural"~"beach|waterfall|cave|hot_spring"];
      way(around:25000,${lat},${lon})["natural"~"beach|waterfall|cave|hot_spring"];

      node(around:15000,${lat},${lon})["tourism"~"hotel|hostel|guest_house|motel|apartment|chalet"];
      way(around:15000,${lat},${lon})["tourism"~"hotel|hostel|guest_house|motel|apartment|chalet"];

      node(around:25000,${lat},${lon})["railway"="station"];
      way(around:25000,${lat},${lon})["railway"="station"];
    );

    out center;
    `;

    let data = await getOverpassData(query);

    let places = [];
    let hotels = [];
    let stations = [];

    if (data) {
        for (const item of data.elements || []) {
            const tags = item.tags || {};

            const isStation = tags.railway === "station";

            const isHotel = [
                "hotel",
                "hostel",
                "guest_house",
                "motel",
                "apartment",
                "chalet",
            ].includes(tags.tourism);

            if (isStation) {
                stations.push(
                    ...formatElements([item], "station")
                );
            } else if (isHotel) {
                hotels.push(
                    ...formatElements([item], "hotel")
                );
            } else {
                places.push(
                    ...formatElements([item], "attraction")
                );
            }
        }
    }

    places = uniqueById(places);
    hotels = uniqueById(hotels);
    stations = uniqueById(stations);

    // Use AI fallback if no attractions were found.
    if (places.length === 0) {
        console.log(
            "No OpenStreetMap attractions found. Starting AI fallback..."
        );

        places = await getVerifiedAIAttractions(lat, lon);
    }

    // Find nearest railway station for each attraction.
    const placesWithStations = places.map((place) => {
        const nearestStation =
            stations
                .map((station) => ({
                    ...station,
                    distanceKm: Number(
                        distanceInKm(
                            place.latitude,
                            place.longitude,
                            station.latitude,
                            station.longitude
                        ).toFixed(2)
                    ),
                }))
                .sort((a, b) => a.distanceKm - b.distanceKm)[0] ||
            null;

        return {
            ...place,
            nearestStation,
        };
    });

    console.log("========== PLACES RESULT ==========");
    console.log("Attractions:", placesWithStations.length);
    console.log("Hotels:", hotels.length);
    console.log("Stations:", stations.length);
    console.log("Sample:", placesWithStations.slice(0, 5));
    console.log("===================================");

    return {
        places: placesWithStations,
        hotels,
        stations,
    };
};
