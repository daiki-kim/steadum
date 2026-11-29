import { sessionAuth } from "@/server/auth";
import { exportRoutes } from "@/server/export";

export const { GET } = exportRoutes(sessionAuth);
