import { adminRoutes } from "@/server/admin";

// Any other address under /api/v1/admin: the same 404 for every method and caller (spec 4.4).
const routes = adminRoutes();

export const GET = routes.notFound;
export const HEAD = routes.notFound;
export const POST = routes.notFound;
export const PUT = routes.notFound;
export const PATCH = routes.notFound;
export const DELETE = routes.notFound;
export const OPTIONS = routes.notFound;
