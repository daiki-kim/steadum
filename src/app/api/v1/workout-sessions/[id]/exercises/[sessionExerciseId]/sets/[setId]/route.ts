import { sessionAuth } from "@/server/auth";
import { workoutSessionRoutes } from "@/server/workouts";

const routes = workoutSessionRoutes(sessionAuth);

export const PATCH = routes.updateSet;
export const DELETE = routes.removeSet;
