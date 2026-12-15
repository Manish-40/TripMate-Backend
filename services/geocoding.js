
const PHOTON_URL = "https://photon.komoot.io/api/";
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

const USER_AGENT = "TripMateTravelPlanner/1.0 (travel planning application)";

function normalizeLocation(location) {
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  return {
    name: location.name || "Unknown location",
    city: location.city || location.name || "",
    state: location.state || "",
    country: location.country || "",
    latitude,
    longitude,
    osmKey: location.osmKey || "",
    osmValue: location.osmValue || "",
    type: location.type || "",
    label: [
      location.name || location.city,
      location.state,
      location.country,
    ]
      .filter(Boolean)
      .join(", "),
  };
}

async function searchPhoton(query) {
  const url = new URL(PHOTON_URL);

  url.searchParams.set("q", query);
  url.searchParams.set("limit", "15");
  url.searchParams.set("lang", "en");

  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    throw new Error(`Photon returned HTTP ${response.status}`);
  }

  const data = await response.json();

  return (data.features || [])
    .map((feature) => {
      const properties = feature.properties || {};
      const coordinates = feature.geometry?.coordinates || [];

      return normalizeLocation({
        name:
          properties.name ||
          properties.city ||
          properties.town ||
          properties.village,

        city:
          properties.city ||
          properties.town ||
          properties.village ||
          properties.name,

        state: properties.state,
        country: properties.country,

        latitude: coordinates[1],
        longitude: coordinates[0],

        osmKey: properties.osm_key,
        osmValue: properties.osm_value,
        type: properties.type,
      });
    })
    .filter(Boolean);
}

async function searchNominatim(query) {
  const url = new URL(NOMINATIM_URL);

  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "15");
  url.searchParams.set("addressdetails", "1");

  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`Nominatim returned HTTP ${response.status}`);
  }

  const data = await response.json();

  return data
    .map((item) => {
      const address = item.address || {};

      const city =
        address.city ||
        address.town ||
        address.village ||
        address.municipality ||
        address.county ||
        "";

      const name =
        item.name ||
        city ||
        item.display_name?.split(",")[0] ||
        "Unknown location";

      return normalizeLocation({
        name,
        city,
        state: address.state || "",
        country: address.country || "",
        latitude: item.lat,
        longitude: item.lon,
        osmKey: item.category || "",
        osmValue: item.type || "",
        type: item.type || "",
      });
    })
    .filter(Boolean);
}

function removeDuplicates(locations) {
  return [
    ...new Map(
      locations.map((location) => [
        `${location.latitude},${location.longitude}`,
        location,
      ])
    ).values(),
  ];
}

export const searchLocations = async (query) => {
  if (typeof query !== "string" || query.trim().length < 2) {
    return [];
  }

  const cleanQuery = query.trim();

  try {
    const photonResults = await searchPhoton(cleanQuery);

    if (photonResults.length > 0) {
      console.log(`Photon found ${photonResults.length} locations for "${cleanQuery}"`);
      return removeDuplicates(photonResults);
    }
  } catch (error) {
    console.error("Photon search failed:", error.message);
  }

  try {
    const nominatimResults = await searchNominatim(cleanQuery);

    console.log(`Nominatim found ${nominatimResults.length} locations for "${cleanQuery}"`);

    return removeDuplicates(nominatimResults);
  } catch (error) {
    console.error("Nominatim search failed:", error.message);
    throw new Error(
      "Location services are temporarily unavailable. Please try again."
    );
  }
};

export const findDestination = async (destination) => {
  if (!destination || !destination.trim()) {
    throw new Error("Please enter a destination.");
  }

  const locations = await searchLocations(destination);

  if (!locations.length) {
    throw new Error(
      "Destination not found. Please enter a valid city name."
    );
  }

  const priority = {
    city: 1,
    town: 2,
    village: 3,
    municipality: 4,
    district: 5,
    suburb: 6,
    hamlet: 7,
  };

  const rankedLocations = [...locations].sort((a, b) => {
    const aPriority =
      a.osmKey === "place"
        ? priority[a.osmValue] || 10
        : 20;

    const bPriority =
      b.osmKey === "place"
        ? priority[b.osmValue] || 10
        : 20;

    return aPriority - bPriority;
  });

  const selected = rankedLocations[0];

  console.log("========== DESTINATION ==========");
  console.log("Search:", destination);
  console.log("Selected:", selected.label);
  console.log("City:", selected.city);
  console.log("State:", selected.state);
  console.log("Country:", selected.country);
  console.log("Latitude:", selected.latitude);
  console.log("Longitude:", selected.longitude);
  console.log("=================================");

  return selected;
};
