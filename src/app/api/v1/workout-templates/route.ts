import { sessionAuth } from "@/server/auth";
import { templateRoutes } from "@/server/templates";

const routes = templateRoutes(sessionAuth);

export const GET = routes.list;
export const POST = routes.create;
