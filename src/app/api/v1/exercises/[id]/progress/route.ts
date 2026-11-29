import { sessionAuth } from "@/server/auth";
import { workoutProgressRoutes } from "@/server/workouts";

export const GET = workoutProgressRoutes(sessionAuth).progress;
