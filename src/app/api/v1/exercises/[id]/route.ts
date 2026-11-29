import { sessionAuth } from "@/server/auth";
import { exerciseRoutes } from "@/server/exercises";

const routes = exerciseRoutes(sessionAuth);

export const GET = routes.get;
export const PATCH = routes.update;
