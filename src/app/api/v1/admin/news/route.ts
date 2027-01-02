import { newsAdminRoutes } from "@/server/news";

// Every method is exported: one the route does not serve answers the same 404 as an
// unknown admin address (Next would otherwise answer 405, or 204 to OPTIONS), spec 4.4.
const routes = newsAdminRoutes();

export const { GET, POST } = routes.list;
export const HEAD = routes.notFound;
export const PUT = routes.notFound;
export const PATCH = routes.notFound;
export const DELETE = routes.notFound;
export const OPTIONS = routes.notFound;
