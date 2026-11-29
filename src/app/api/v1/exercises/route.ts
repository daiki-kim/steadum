import { sessionAuth } from "@/server/auth";
import { exerciseRoutes } from "@/server/exercises";

const routes = exerciseRoutes(sessionAuth);

export const GET = routes.list;
export const POST = routes.create;
