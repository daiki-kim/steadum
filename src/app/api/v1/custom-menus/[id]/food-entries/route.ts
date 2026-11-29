import { sessionAuth } from "@/server/auth";
import { menuRoutes } from "@/server/menus";

export const { expand: POST } = menuRoutes(sessionAuth);
