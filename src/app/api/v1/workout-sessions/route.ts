import { sessionAuth } from "@/server/auth";
import { workoutSessionRoutes } from "@/server/workouts";

const routes = workoutSessionRoutes(sessionAuth);

export const GET = routes.list;
export const POST = routes.start;
