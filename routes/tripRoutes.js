
import express from "express";
import Trip from "../models/Trip.js";

import { findDestination } from "../services/geocoding.js";
import { findPlaces } from "../services/places.js";
import { createAIItinerary } from "../services/aiPlanner.js";

const router = express.Router();

router.post("/generate", async (req, res) => {
    try {
        const {
            from,
            dest,
            startDate,
            days,
            travelers,
            budget,
            pace,
            interests
        } = req.body;

        if (!from || !dest) {
            return res.status(400).json({
                success: false,
                message: "Starting city and destination are required."
            });
        }

        if (
            !Number.isInteger(Number(days)) ||
            Number(days) < 5 ||
            Number(days) > 30
        ) {
            return res.status(400).json({
                success: false,
                message: "Trip duration must be between 5 and 30 days."
            });
        }

        if (
            !Number.isInteger(Number(travelers)) ||
            Number(travelers) < 1
        ) {
            return res.status(400).json({
                success: false,
                message: "At least one traveler is required."
            });
        }

        // 1. Find destination coordinates and location details.
        const destination = await findDestination(dest);
        console.log("Destination entered:", dest);
        console.log("Geocoding result:", destination);
        console.log("Latitude:", destination.latitude);
        console.log("Longitude:", destination.longitude);

        // 2. Find real attractions, hotels and railway stations.
        const { places, hotels, stations } = await findPlaces(
            destination.latitude,
            destination.longitude
        );
        console.log("Total attractions:", places.length);
        console.log("Total hotels:", hotels.length);
        console.log("Total stations:", stations.length);

        console.log(
            "First 5 attractions:",
            places.slice(0, 5)
        );

        if (!places.length) {
            return res.status(404).json({
                success: false,
                message: "No attractions found for this destination."
            });
        }

        // 3. Generate itinerary with Gemini.
        const itinerary = await createAIItinerary({
            destination: destination.label,
            days: Number(days),
            travelers: Number(travelers),
            budget: Number(budget) || 0,
            pace: pace || "balanced",
            interests: Array.isArray(interests) ? interests : [],
            places
        });

        // 4. Save trip in MongoDB.
        const trip = await Trip.create({
            from,
            dest,
            destinationDetails: {
                city: destination.city,
                state: destination.state,
                country: destination.country,
                latitude: destination.latitude,
                longitude: destination.longitude
            },
            startDate: startDate || "",
            days: Number(days),
            travelers: Number(travelers),
            budget: Number(budget) || 0,
            pace: pace || "balanced",
            interests: Array.isArray(interests) ? interests : [],
            places,
            hotels,
            itinerary: itinerary.days
        });

        // 5. Send generated trip to frontend.
        res.status(201).json({
            success: true,
            message: "Trip generated successfully!",
            trip: {
                ...trip.toObject(),
                ai: {
                    title: itinerary.title,
                    summary: itinerary.summary,
                    travelTips: itinerary.travelTips
                },
                stations
            }
        });

    } catch (error) {
        console.error("Trip generation error:", error);

        res.status(500).json({
            success: false,
            message: error.message || "Unable to generate trip."
        });
    }
});

// Get all saved trips.
router.get("/", async (req, res) => {
    try {
        const trips = await Trip.find().sort({ createdAt: -1 });

        res.json({
            success: true,
            trips
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// Get one saved trip.
router.get("/:id", async (req, res) => {
    try {
        const trip = await Trip.findById(req.params.id);

        if (!trip) {
            return res.status(404).json({
                success: false,
                message: "Trip not found."
            });
        }

        res.json({
            success: true,
            trip
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// Delete a saved trip.
router.delete("/:id", async (req, res) => {
    try {
        const trip = await Trip.findByIdAndDelete(req.params.id);

        if (!trip) {
            return res.status(404).json({
                success: false,
                message: "Trip not found."
            });
        }

        res.json({
            success: true,
            message: "Trip deleted successfully."
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

export default router;
