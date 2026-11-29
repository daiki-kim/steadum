import { sessionAuth } from "@/server/auth";
import { foodRoutes } from "@/server/foods";

const routes = foodRoutes(sessionAuth);

export const DELETE = routes.deleteServing;
