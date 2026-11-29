import { sessionAuth } from "@/server/auth";
import { nutritionTargetRoutes } from "@/server/targets";

export const { GET, POST } = nutritionTargetRoutes(sessionAuth);
