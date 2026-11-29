import { sessionAuth } from "@/server/auth";
import { profileRoutes } from "@/server/profile/routes";

export const { GET, PATCH } = profileRoutes(sessionAuth);
