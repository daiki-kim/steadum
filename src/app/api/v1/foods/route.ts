import { sessionAuth } from "@/server/auth";
import { foodRoutes } from "@/server/foods";

const routes = foodRoutes(sessionAuth);

export const GET = routes.list;
export const POST = routes.create;
