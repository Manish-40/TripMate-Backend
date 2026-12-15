
import { GoogleGenAI } from "@google/genai";

if (!process.env.GEMINI_API_KEY) {
  throw new Error("GEMINI_API_KEY is missing in .env");
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

const MODEL =
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

// Extract text safely from Gemini response.
function getResponseText(response) {
  if (typeof response.text === "string") {
    return response.text.trim();
  }

  if (typeof response.text === "function") {
    return response.text().trim();
  }

  const parts =
    response.candidates?.[0]?.content?.parts || [];

  return parts
    .map((part) => part.text || "")
    .join("")
    .trim();
}

// Parse JSON, including responses surrounded by Markdown fences.
function parseAIResponse(text) {
  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }

  let cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (error) {
    // Try extracting the JSON object from surrounding text.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");

    if (start === -1 || end === -1 || end <= start) {
      console.error("Gemini response was not JSON:", text);
      throw new Error("Gemini did not return valid JSON.");
    }

    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      console.error("Gemini JSON parsing failed:", error.message);
      console.error("Gemini response:", text);

      throw new Error(
        "Gemini returned invalid JSON. Please try again."
      );
    }
  }
}

export const createAIItinerary = async ({
  destination,
  days,
  travelers,
  budget,
  pace,
  interests = [],
  places = [],
}) => {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("Gemini API key is missing in .env");
  }

  const totalDays = Number(days);

  if (!Number.isInteger(totalDays) || totalDays < 1) {
    throw new Error("Please provide a valid trip duration.");
  }

  if (!Array.isArray(places) || places.length === 0) {
    throw new Error(
      "No tourist attractions were found for this destination."
    );
  }

  // Prepare verified attractions for Gemini.
  const availablePlaces = places
    .filter((place) => place && place.id && place.name)
    .slice(0, 100)
    .map((place) => ({
      id: String(place.id),
      name: place.name,
      category: place.category || "attraction",
    }));

  if (availablePlaces.length === 0) {
    throw new Error("No valid attractions are available.");
  }

  const prompt = `
You are an expert travel itinerary planner.

Create a ${totalDays}-day travel itinerary.

DESTINATION: ${destination}
TRAVELERS: ${travelers}
TOTAL BUDGET: ${budget} INR
TRAVEL PACE: ${pace}
INTERESTS: ${interests.join(", ")}

AVAILABLE REAL ATTRACTIONS:
${JSON.stringify(availablePlaces)}

STRICT RULES:

1. Return exactly ${totalDays} days.
2. Use ONLY the place IDs listed above.
3. Never create new place IDs or attraction names.
4. Do not repeat an attraction.
5. Spread attractions across the available days.
6. Plan 2 to 4 attractions per day when enough places are available.
7. If there are not enough attractions, use fewer activities.
8. Group geographically nearby attractions together where possible.
9. Provide a suggested visit time for every activity.
10. Provide a short reason for visiting each attraction.
11. Do not invent hotel names, prices, opening hours or distances.
12. Every activity must contain a valid placeId.
13. Return JSON only, without Markdown or explanations.

REQUIRED JSON FORMAT:

{
  "title": "Trip title",
  "summary": "Short trip summary",
  "days": [
    {
      "day": 1,
      "title": "Day title",
      "activities": [
        {
          "placeId": "photon-1",
          "time": "09:00 AM",
          "reason": "Reason for visiting"
        }
      ]
    }
  ],
  "travelTips": [
    "Useful travel tip"
  ]
}

Make sure the days array contains exactly ${totalDays} objects.
`;

  console.log("Generating AI itinerary...");
  console.log("Gemini model:", MODEL);
  console.log("Destination:", destination);
  console.log("Duration:", totalDays);
  console.log("Available attractions:", availablePlaces.length);

  let response;

  try {
    response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        temperature: 0.2,
      },
    });
  } catch (error) {
    console.error("Gemini API error:", error);

    throw new Error(
      `Gemini API request failed: ${error.message}`
    );
  }

  const responseText = getResponseText(response);

  console.log(
    "Gemini response received:",
    responseText.slice(0, 1000)
  );

  const result = parseAIResponse(responseText);

  if (!result || typeof result !== "object") {
    throw new Error("Gemini returned an invalid itinerary.");
  }

  if (!Array.isArray(result.days)) {
    throw new Error("Gemini did not return a valid days array.");
  }

  // Match Gemini's place IDs with actual verified places.
  const placeMap = new Map(
    places
      .filter((place) => place?.id)
      .map((place) => [String(place.id), place])
  );

  const usedPlaceIds = new Set();

  const itineraryDays = result.days
    .slice(0, totalDays)
    .map((day, index) => {
      const activities = Array.isArray(day.activities)
        ? day.activities
        : [];

      const validActivities = activities
        .filter((activity) => {
          const id = String(activity?.placeId || "");

          if (!placeMap.has(id)) return false;
          if (usedPlaceIds.has(id)) return false;

          usedPlaceIds.add(id);
          return true;
        })
        .map((activity) => {
          const place = placeMap.get(
            String(activity.placeId)
          );

          return {
            placeId: String(activity.placeId),
            time: activity.time || "09:00 AM",
            reason:
              activity.reason ||
              "Explore this attraction.",
            place,
          };
        });

      return {
        day: index + 1,
        title: day.title || `Day ${index + 1}`,
        activities: validActivities,
      };
    });

  // Ensure exactly the requested number of days.
  while (itineraryDays.length < totalDays) {
    itineraryDays.push({
      day: itineraryDays.length + 1,
      title: `Day ${itineraryDays.length + 1}`,
      activities: [],
    });
  }

  const totalActivities = itineraryDays.reduce(
    (total, day) => total + day.activities.length,
    0
  );

  if (totalActivities === 0) {
    console.error(
      "Gemini returned no matching attraction IDs."
    );

    throw new Error(
      "AI could not create an itinerary using the available attractions."
    );
  }

  console.log("========== AI ITINERARY ==========");
  console.log("Title:", result.title);
  console.log("Days:", itineraryDays.length);
  console.log("Activities:", totalActivities);
  console.log("==================================");

  return {
    title: result.title || `${destination} Travel Plan`,
    summary: result.summary || "",
    days: itineraryDays,
    travelTips: Array.isArray(result.travelTips)
      ? result.travelTips
      : [],
  };
};
