import { sessionAuth } from "@/server/auth";
import { menuRoutes } from "@/server/menus";

const routes = menuRoutes(sessionAuth);

export const GET = routes.list;
export const POST = routes.create;
