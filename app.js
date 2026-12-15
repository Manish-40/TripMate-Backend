import "dotenv/config";
import dotenv from "dotenv";
import express from "express";
import cors from "cors";

import connectDB from "./config/db.js";
import locationRoutes from "./routes/locationRoutes.js";
import tripRoutes from "./routes/tripRoutes.js";
import generateTrip from "./routes/generateTrip.js";

const app = express();

const allowedOrigins=[
  "http://localhost:5173",
  "https://trip-mate-frontend-p2eo6ej0v-manish-solankis-projects-9d0d6d29.vercel.app"]
app.use(cors({
  origin: allowedOrigins,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  credentials: true
}));

app.use(express.json({ limit: "2mb" }));

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "TripMate backend is running!"
  });
});

app.use("/api/locations", locationRoutes);
app.use("/api/trips", generateTrip);
app.use("/api/trips", tripRoutes);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  await connectDB();

  app.listen(PORT, () => {
    console.log(`TripMate server running on port ${PORT}`);
  });
};

startServer();
