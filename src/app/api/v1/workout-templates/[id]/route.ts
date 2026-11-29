import { sessionAuth } from "@/server/auth";
import { templateRoutes } from "@/server/templates";

const routes = templateRoutes(sessionAuth);

export const GET = routes.get;
export const PATCH = routes.update;
