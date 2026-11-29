import { sessionAuth } from "@/server/auth";
import { mealRoutes } from "@/server/meals";

const routes = mealRoutes(sessionAuth);

export const PATCH = routes.update;
export const DELETE = routes.remove;
