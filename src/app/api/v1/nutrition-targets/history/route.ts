import { sessionAuth } from "@/server/auth";
import { nutritionTargetRoutes } from "@/server/targets";

export const { history: GET } = nutritionTargetRoutes(sessionAuth);
