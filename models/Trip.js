
import mongoose from "mongoose";

const tripSchema = new mongoose.Schema(
  {
    from: {
      type: String,
      required: true,
      trim: true
    },

    dest: {
      type: String,
      required: true,
      trim: true
    },

    destinationDetails: {
      city: String,
      state: String,
      country: String,
      latitude: Number,
      longitude: Number
    },

    startDate: {
      type: String,
      default: ""
    },

    days: {
      type: Number,
      required: true,
      min: 5,
      max: 30
    },

    travelers: {
      type: Number,
      required: true,
      min: 1
    },

    budget: {
      type: Number,
      default: 0
    },

    pace: {
      type: String,
      default: "balanced"
    },

    interests: {
      type: [String],
      default: []
    },

    places: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },

    hotels: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },

    itinerary: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    }
  },
  {
    timestamps: true
  }
);

const Trip = mongoose.model("Trip", tripSchema);

export default Trip;
