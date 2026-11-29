import { sessionAuth } from "@/server/auth";
import { workoutSessionRoutes } from "@/server/workouts";

const routes = workoutSessionRoutes(sessionAuth);

export const POST = routes.addExercise;
