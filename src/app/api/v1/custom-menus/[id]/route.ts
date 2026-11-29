import { sessionAuth } from "@/server/auth";
import { menuRoutes } from "@/server/menus";

const routes = menuRoutes(sessionAuth);

export const GET = routes.get;
export const PATCH = routes.update;
