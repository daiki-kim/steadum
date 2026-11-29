import { sessionAuth } from "@/server/auth";
import { workoutSessionRoutes } from "@/server/workouts";

const routes = workoutSessionRoutes(sessionAuth);

export const GET = routes.get;
export const PATCH = routes.update;
export const DELETE = routes.remove;
