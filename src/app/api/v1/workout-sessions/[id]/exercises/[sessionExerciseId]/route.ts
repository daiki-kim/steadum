import { sessionAuth } from "@/server/auth";
import { workoutSessionRoutes } from "@/server/workouts";

const routes = workoutSessionRoutes(sessionAuth);

export const PATCH = routes.updateExercise;
export const DELETE = routes.removeExercise;
