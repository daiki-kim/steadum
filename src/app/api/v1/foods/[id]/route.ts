import { sessionAuth } from "@/server/auth";
import { foodRoutes } from "@/server/foods";

const routes = foodRoutes(sessionAuth);

export const GET = routes.get;
export const PATCH = routes.update;
